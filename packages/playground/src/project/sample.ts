// 示例项目：使用 playground.ipkg 指定源码目录（src）与入口模块（Main），按模块分类组织在子目录中。
export const SAMPLE_FILES: Record<string, string> = {
  'playground.ipkg': `package playground
version = 0.1.0
sourcedir = "src"
main = Main
executable = "playground"
depends = base, prelude
`,
  'src/Main.idr': `module Main

import Geometry.Shapes

main : IO ()
main = putStrLn ("hello, world! total area = " ++ show (totalArea shapes))
`,
  'src/Geometry/Shapes.idr': `module Geometry.Shapes

-- 简单的建模：用一个和类型把几种图形表示成同一个类型，
-- 再用模式匹配为每种图形分别计算。
-- 在求值面板试试：area (Rect 3 4)、totalArea shapes、map show shapes

||| 平面图形。
public export
data Shape
  = Circle Double                  -- 圆：半径
  | Rect Double Double             -- 矩形：宽、高
  | Triangle Double Double Double  -- 三角形：三条边长

||| 面积；三角形用海伦公式。
export
area : Shape -> Double
area (Circle r) = pi * r * r
area (Rect w h) = w * h
area (Triangle a b c) =
  let s = (a + b + c) / 2 in
      sqrt (s * (s - a) * (s - b) * (s - c))

||| 周长。
export
perimeter : Shape -> Double
perimeter (Circle r) = 2 * pi * r
perimeter (Rect w h) = 2 * (w + h)
perimeter (Triangle a b c) = a + b + c

||| 按比例放大或缩小。
export
scale : Double -> Shape -> Shape
scale k (Circle r) = Circle (k * r)
scale k (Rect w h) = Rect (k * w) (k * h)
scale k (Triangle a b c) = Triangle (k * a) (k * b) (k * c)

-- 求值结果里的字符串会被转义，所以这里只用 ASCII。
export
Show Shape where
  show (Circle r) = "Circle r=" ++ show r
  show (Rect w h) = "Rect " ++ show w ++ "x" ++ show h
  show (Triangle a b c) = "Triangle " ++ show a ++ "/" ++ show b ++ "/" ++ show c

||| 一组图形的总面积。
export
totalArea : List Shape -> Double
totalArea = sum . map area

export
shapes : List Shape
shapes = [Circle 1, Rect 3 4, Triangle 3 4 5, scale 2 (Rect 1 1)]
`,
  'src/Proofs/Nat.idr': `module Proofs.Nat

import Data.Vect

-- 类型即命题，程序即证明：类型检查通过，证明就成立。
-- %default total 要求每个函数都是全函数（覆盖所有情况并且终止），否则证明不可信。
%default total

||| n + 0 = n。加法按第一个参数递归定义，所以要对 n 归纳。
plusZero : (n : Nat) -> n + 0 = n
plusZero Z = Refl
plusZero (S k) = cong S (plusZero k)

||| 加法结合律。
plusAssoc : (a, b, c : Nat) -> a + (b + c) = (a + b) + c
plusAssoc Z b c = Refl
plusAssoc (S k) b c = cong S (plusAssoc k b c)

||| 偶数的归纳定义：0 是偶数；n 是偶数，则 n + 2 也是。
public export
data Even : Nat -> Type where
  EvenZ : Even Z
  EvenSS : Even n -> Even (S (S n))

||| 两个偶数之和还是偶数。
evenPlus : Even m -> Even n -> Even (m + n)
evenPlus EvenZ en = en
evenPlus (EvenSS em) en = EvenSS (evenPlus em en)

||| 4 是偶数：证明就是一个具体的值。
fourIsEven : Even 4
fourIsEven = EvenSS (EvenSS EvenZ)

||| 1 不是偶数：没有构造子能产生 Even 1，两种情况都是 impossible。
oneNotEven : Not (Even 1)
oneNotEven EvenZ impossible
oneNotEven (EvenSS _) impossible

||| 长度写进类型：取头部只接受非空向量，不需要处理空的情况。
safeHead : Vect (S n) a -> a
safeHead (x :: _) = x

||| 对向量做 map，长度不变由类型保证。
mapKeepsLength : (f : a -> b) -> (xs : Vect n a) -> length (map f xs) = length xs
mapKeepsLength f [] = Refl
mapKeepsLength f (x :: xs) = cong S (mapKeepsLength f xs)
`,
  'src/Interactive/Holes.idr': `module Interactive.Holes

import Data.Vect
import Geometry.Shapes

-- 编辑器的交互功能：把鼠标放到名字上看类型，按 Ctrl+. 打开代码操作。

||| 把两个向量拼起来，长度在类型里相加。
joinV : Vect n a -> Vect m a -> Vect (n + m) a
joinV xs ys = xs ++ ys

-- 把鼠标放到 x 上：在两个分支里，x 的类型被依赖模式匹配收窄。
pick : (b : Bool) -> (if b then Nat else String) -> String
pick True x = show (x + 1)
pick False x = x ++ "!"

-- 洞 ?rest 的目标类型和上下文显示在提示里。
describeAll : List Shape -> String
describeAll shapes = ?rest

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
}
