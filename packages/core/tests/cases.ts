export type 验证案例 = { 名称: string; 正文: string; 接受: boolean }

export let 验证案例列表: readonly 验证案例[] = [
  {
    名称: 'VectorGood',
    正文: 'import Data.Vect\nvalue : Vect 2 Integer\nvalue = [1, 2]',
    接受: true,
  },
  {
    名称: 'VectorBad',
    正文: 'import Data.Vect\nvalue : Vect 3 Integer\nvalue = [1, 2]',
    接受: false,
  },
  {
    名称: 'EqualityGood',
    正文: 'value : (2 + 2 = 4)\nvalue = Refl',
    接受: true,
  },
  {
    名称: 'EqualityBad',
    正文: 'value : (2 + 2 = 5)\nvalue = Refl',
    接受: false,
  },
  { 名称: 'SyntaxBad', 正文: 'value : Nat\nvalue = )', 接受: false },
  {
    名称: 'EscapeHole',
    正文: 'witness : Void\nwitness = ?missing',
    接受: true,
  },
  {
    名称: 'EscapeBelieve',
    正文: 'witness : Void\nwitness = believe_me ()',
    接受: true,
  },
  {
    名称: 'TotalLoop',
    正文: '%default total\nwitness : Void\nwitness = witness',
    接受: false,
  },
  {
    名称: 'ChineseLengthGood',
    正文: 'value : (Prelude.String.length "你好" = 2)\nvalue = Refl',
    接受: true,
  },
  {
    名称: 'ChineseLengthBad',
    正文: 'value : (Prelude.String.length "你好" = 6)\nvalue = Refl',
    接受: false,
  },
  {
    名称: 'EmojiLengthGood',
    正文: 'value : (Prelude.String.length "😀" = 1)\nvalue = Refl',
    接受: true,
  },
  {
    名称: 'EmojiLengthBad',
    正文: 'value : (Prelude.String.length "😀" = 2)\nvalue = Refl',
    接受: false,
  },
  {
    名称: 'LargeIntegerGood',
    正文: 'value : (the Integer 12345678901234567890 + 1 = 12345678901234567891)\nvalue = Refl',
    接受: true,
  },
  {
    名称: 'LargeIntegerBad',
    正文: 'value : (the Integer 12345678901234567890 + 1 = 12345678901234567892)\nvalue = Refl',
    接受: false,
  },
  {
    名称: 'WideIntGood',
    正文: 'value : (cast {to = Integer} (the Int (2147483647 + 1)) = 2147483648)\nvalue = Refl',
    接受: true,
  },
  {
    名称: 'WideIntBad',
    正文: 'value : (cast {to = Integer} (the Int (2147483647 + 1)) = -2147483648)\nvalue = Refl',
    接受: false,
  },
  {
    名称: 'NulGood',
    正文: 'value : (Prelude.String.length "a\\0b" = 3)\nvalue = Refl',
    接受: true,
  },
  {
    名称: 'NulBad',
    正文: 'value : (Prelude.String.length "a\\0b" = 1)\nvalue = Refl',
    接受: false,
  },
  {
    名称: 'CharGood',
    正文: "value : (cast {to = Integer} (the Char '😀') = 128512)\nvalue = Refl",
    接受: true,
  },
  {
    名称: 'CharBad',
    正文: "value : (cast {to = Integer} (the Char '😀') = 55357)\nvalue = Refl",
    接受: false,
  },
]

export let 预编译案例: readonly 验证案例[] = [
  {
    名称: 'NativeLemmaGood',
    正文: 'import NativeLemma\nvalue : (Prelude.String.length "😀" = 1)\nvalue = nativeLen',
    接受: true,
  },
  {
    名称: 'NativeLemmaBad',
    正文: 'import NativeLemma\n%default total\noneNotTwo : (the Nat 1 = 2) -> Void\noneNotTwo Refl impossible\nbad : Void\nbad = oneNotTwo (trans (sym nativeLen) Refl)',
    接受: false,
  },
]
