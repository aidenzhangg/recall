// Lets a test import a source file that imports others: Node runs the TypeScript itself, but needs the ".ts" endings.
import { registerHooks } from 'node:module'
registerHooks({ resolve: (name, context, next) => next(/^\.\/\w+$/.test(name) && context.parentURL?.includes('/src/') ? `${name}.ts` : name, context) })
export const load = name => import(new URL(`../src/${name}.ts`, import.meta.url))
