/* 開發模式（npm run dev）用的 JSX 編譯目標，做的事和 jsx-runtime.js 一樣 */
import { jsxDEV as reactJsxDEV } from 'react/jsx-dev-runtime'
import { localize, Fragment } from './jsx-runtime.js'

export { Fragment }
export const jsxDEV = (type, props, key, isStatic, source, self) =>
  reactJsxDEV(type, localize(type, props), key, isStatic, source, self)
