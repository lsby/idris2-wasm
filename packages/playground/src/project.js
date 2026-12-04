// 演示用的小项目：两个模块，其中一个带洞和依赖类型。
export const files = {
  'Main.idr': `module Main

import Data.Vect
import Shapes

||| 把两个向量拼起来，长度在类型里相加。
joinV : Vect n a -> Vect m a -> Vect (n + m) a
joinV xs ys = xs ++ ys

-- 把鼠标放到 x 上：在两个分支里，x 的类型被依赖模式匹配收窄。
pick : (b : Bool) -> (if b then Nat else String) -> String
pick True x = show (x + 1)
pick False x = x ++ "!"

-- 洞 ?rest 的目标类型和上下文显示在提示里。
totalArea : List Shape -> Double
totalArea shapes = ?rest

-- 改成 Vect 3 Nat 试试类型错误。
three : Vect 2 Nat
three = [1, 2]

-- 光标放在 s 上按 Ctrl+. 拆分情况。
describe : Shape -> String
describe s = ?describe_rhs

-- 光标放在 ?pairUp_rhs 上按 Ctrl+. 自动填洞。
pairUp : a -> b -> (a, b)
pairUp x y = ?pairUp_rhs

-- 光标放在 swap 上按 Ctrl+. 生成定义；在空行输入名字的开头试试补全。
swap : (a, b) -> (b, a)
`,
  'Shapes.idr': `module Shapes

public export
data Shape = Circle Double | Rect Double Double

||| 图形的面积。
export
area : Shape -> Double
area (Circle r) = 3.14159 * r * r
area (Rect w h) = w * h
`,
}
