"""Trains Recall's search re-ranker and compares it with the fixed rule it replaces.

    pip install -r ml/requirements.txt
    node ml/features.mjs      (writes ml/features.json)
    python ml/train.py        (writes extension/src/rerankModel.ts)

The model is a logistic regression: for a question and a piece of the notes, how likely is it that the piece answers the
question? Everything is chosen by cross-validation that leaves out whole subjects, so the model is always scored on a
subject it has not seen. The test subjects are only used for the final table.
"""
import json
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score
from sklearn.model_selection import GridSearchCV, LeaveOneGroupOut, cross_val_predict
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

HERE = Path(__file__).parent
OUTPUT = HERE.parent / "extension" / "src" / "rerankModel.ts"
LIMIT = 6  # the most pieces Recall sends to the AI
MIN_FOUND = 0.99  # the cutoff may lose at most this share of right pieces in cross-validation


def table(rows):
    """One line per question-and-piece pair, and which question each line belongs to."""
    x = np.array([p["values"] for r in rows for p in r["pieces"]])
    y = np.array([p["right"] for r in rows for p in r["pieces"]])
    question = np.array([i for i, r in enumerate(rows) for _ in r["pieces"]])
    return x, y, question


def ranked(rows, chance, cutoff):
    """For each question, the pieces that would be used, best first: 1 for the right one, 0 for others."""
    question = table(rows)[2]
    lists = []
    for i, row in enumerate(rows):
        mine = chance[question == i]
        order = [n for n in np.argsort(-mine, kind="stable") if mine[n] >= cutoff][:LIMIT]
        lists.append([row["pieces"][n]["right"] for n in order])
    return lists


def report(name, rows, lists):
    answer = [l for r, l in zip(rows, lists) if r["kind"] == "answer"]
    def empty(kind):
        chosen = [l for r, l in zip(rows, lists) if r["kind"] == kind]
        return f"{sum(not l for l in chosen)}/{len(chosen)}"
    both = [sum(l) == 2 for r, l in zip(rows, lists) if r["kind"] == "compare"]
    first = sum(l[:1] == [1] for l in answer)
    top3 = sum(1 in l[:3] for l in answer)
    extra = sum(len(l) - sum(l) for l in answer) / len(answer)
    print(f"  {name:<12} first {first}/{len(answer)}  top 3 {top3}/{len(answer)}  wrong pieces per question {extra:.2f}"
          f"  comparisons with both parts {sum(both)}/{len(both)}"
          f"  not in notes, rejected {empty('missing')}  off-topic, rejected {empty('off')}")


def main():
    data = json.loads((HERE / "features.json").read_text())
    rows = data["rows"]
    train = [r for r in rows if r["split"] == "train"]
    x, y, question = table(train)
    subject = np.array([r["subject"] for r in train])[question]

    model = make_pipeline(StandardScaler(), LogisticRegression(max_iter=5000))
    search = GridSearchCV(model, {"logisticregression__alpha": [0.1, 0.3, 1, 3, 10, 30, 100],
                                  "logisticregression__class_weight": [None, "balanced"]},
                          scoring="average_precision", cv=LeaveOneGroupOut()).fit(x, y, groups=subject)
    best = search.best_estimator_
    chance = cross_val_predict(best, x, y, groups=subject, cv=LeaveOneGroupOut(), method="predict_proba")[:, 1]
    # The highest cutoff that still keeps nearly every right piece.
    cutoff = float(np.quantile(chance[y == 1], 1 - MIN_FOUND, method="lower"))
    print(f"{len(train)} training questions, {len(y)} pairs, {y.sum()} right; {search.best_params_}")
    print(f"average precision {average_precision_score(y, chance):.3f} (similarity alone {average_precision_score(y, x[:, 0]):.3f}), cutoff {cutoff:.3f}\n")

    print("Cross-validation on the training subjects")
    report("fixed rule", train, [r["before"] for r in train])
    report("re-ranker", train, ranked(train, chance, cutoff))
    for split, title in (("test", "Test subjects, never used above"), ("earlier", "Earlier test questions")):
        for long in (False, True):
            chosen = [r for r in rows if r["split"] == split and r["long"] == long]
            if not chosen:
                continue
            print(f"{title}{', in long notes' if long else ''}")
            report("fixed rule", chosen, [r["before"] for r in chosen])
            report("re-ranker", chosen, ranked(chosen, best.predict_proba(table(chosen)[0])[:, 1], cutoff))

    # Fold the scaling into the weights, so the extension only multiplies and adds.
    scale, regression = best[0], best[1]
    weights = regression.coef_[0] / scale.scale_
    intercept = regression.intercept_[0] - (weights * scale.mean_).sum()
    numbers = lambda values: ", ".join(f"{v:.6g}" for v in values)
    OUTPUT.write_text(
        "// Written by ml/train.py; do not edit by hand. Logistic regression weights for the features in rerank.ts:\n"
        f"// {', '.join(data['features'])}\n"
        f"export const rerankModel = {{ weights: [{numbers(weights)}], intercept: {intercept:.6g}, cutoff: {cutoff:.4g} }}\n",
        encoding="utf8", newline="\n")
    print("\nweights:", dict(zip(data["features"], regression.coef_[0].round(2))))


if __name__ == "__main__":
    main()
