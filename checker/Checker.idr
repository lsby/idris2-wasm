module Checker

import Compiler.Common
import Compiler.ES.Javascript
import Compiler.Inline
import Compiler.ES.Node
import Core.AutoSearch
import Core.Context
import Core.Core
import Core.Directory
import Core.FC
import Core.Env
import Core.InitPrimitives
import Core.LinearCheck
import Core.Metadata
import Core.Name
import Core.Normalise
import Core.TT
import Core.Unify
import Data.String
import Algebra.Semiring
import Idris.Desugar
import Idris.Doc.Annotations
import Idris.Doc.Display
import Idris.Doc.String
import Idris.Error
import Idris.IDEMode.Holes
import Idris.IDEMode.Parser
import Idris.ModTree
import Idris.ProcessIdr
import Idris.Pretty
import Idris.REPL
import Idris.REPL.Common
import Idris.REPL.Opts
import Idris.Syntax
import TTImp.Elab
import TTImp.Elab.Check
import TTImp.TTImp
import Libraries.Text.PrettyPrint.Prettyprinter.Doc
import Libraries.Data.PosMap
import Protocol.IDE.Decoration
import Protocol.SExp
import System
import System.File
import Core.Options

%default covering

-- 协议：stdout 中以 AXIOM_ 开头的行由宿主解析并从可读输出中移除。
--   AXIOM_DIAGNOSTIC <json>  一条错误诊断
--   AXIOM_OUTPUT <path>      生成代码在虚拟文件系统中的路径
--   AXIOM_CHECK_ACCEPTED     检查（以及请求的代码生成）全部成功
-- 常驻模式（--serve）另有：
--   AXIOM_READY              初始化完成，可以接收请求
--   AXIOM_RESPONSE <json>    对一条请求的回答：{"id":..,"ok":true,"result":..} 或 {"id":..,"ok":false,"error":..}
-- 常驻模式的请求是一行 S 表达式：(<id> (:<命令> <参数>...))，与 IDE 模式一样符号带冒号。
-- JSON 只含 ASCII，非 ASCII 字符写成 \u 转义，行列号保持 Idris 的 0 起始。

hexDigit : Int -> Char
hexDigit n = if n < 10 then chr (ord '0' + n) else chr (ord 'a' + n - 10)

hex4 : Int -> String
hex4 n = pack (map (\shift => hexDigit ((n `div` shift) `mod` 16)) [4096, 256, 16, 1])

escapeChar : Char -> String
escapeChar '"' = "\\\""
escapeChar '\\' = "\\\\"
escapeChar c =
  let n = ord c in
  if n >= 32 && n < 127 then singleton c
  else if n < 65536 then "\\u" ++ hex4 n
  else let m = n - 65536 in
       "\\u" ++ hex4 (55296 + m `div` 1024) ++ "\\u" ++ hex4 (56320 + m `mod` 1024)

jsonString : String -> String
jsonString s = "\"" ++ fastConcat (map escapeChar (unpack s)) ++ "\""

jsonPos : FilePos -> String
jsonPos (line, col) = "[" ++ show line ++ "," ++ show col ++ "]"

locationJson : {auto c : Ref Ctxt Defs} -> Maybe FC -> Core String
locationJson Nothing = pure "null"
locationJson (Just fc) =
  case isNonEmptyFC fc of
    Nothing => pure "null"
    Just (origin, start, end) => do
      file <- case origin of
        PhysicalIdrSrc ident => catch (Just <$> nsToSource fc ident) (\_ => pure Nothing)
        PhysicalPkgSrc fname => pure (Just fname)
        Virtual _ => pure Nothing
      pure $ "{\"file\":" ++ maybe "null" jsonString file
          ++ ",\"start\":" ++ jsonPos start ++ ",\"end\":" ++ jsonPos end ++ "}"

diagnosticJson : {auto c : Ref Ctxt Defs} ->
                 {auto s : Ref Syn SyntaxInfo} ->
                 {auto o : Ref ROpts REPLOpts} ->
                 String -> Error -> Core String
diagnosticJson phase err = do
  location <- locationJson (getErrorLoc err)
  message <- perror (killErrorLoc err)
  pure $ "{\"phase\":" ++ jsonString phase
    ++ ",\"severity\":\"error\",\"location\":" ++ location
    ++ ",\"message\":" ++ jsonString (show message) ++ "}"

emitDiagnostic : {auto c : Ref Ctxt Defs} ->
                 {auto s : Ref Syn SyntaxInfo} ->
                 {auto o : Ref ROpts REPLOpts} ->
                 String -> Error -> Core ()
emitDiagnostic phase err = do
  json <- diagnosticJson phase err
  coreLift $ putStrLn ("AXIOM_DIAGNOSTIC " ++ json)

-- Idris.REPL.prepareExp 在 0.8.0 中未导出；以下步骤与它相同（REPL 局部声明为空）。
prepareMain : {auto c : Ref Ctxt Defs} ->
              {auto s : Ref Syn SyntaxInfo} ->
              {auto m : Ref MD Metadata} ->
              {auto u : Ref UST UState} ->
              {auto o : Ref ROpts REPLOpts} ->
              Core ClosedTerm
prepareMain = do
  ttimp <- desugar AnyExpr [] (PApp replFC (PRef replFC (UN $ Basic "unsafePerformIO"))
                                           (PRef replFC (UN $ Basic "main")))
  inidx <- resolveName (UN $ Basic "[input]")
  (tm, _) <- elabTerm inidx InExpr [] (MkNested []) Env.empty ttimp Nothing
  erased <- linearCheck replFC linear True Env.empty tm
  compileAndInlineAll
  pure erased

generate : {auto c : Ref Ctxt Defs} ->
           {auto s : Ref Syn SyntaxInfo} ->
           {auto m : Ref MD Metadata} ->
           {auto u : Ref UST UState} ->
           {auto o : Ref ROpts REPLOpts} ->
           Codegen -> String -> Core ()
generate cg outfile = do
  setOutputDir (Just "/out")
  -- 与 `idris2 -o` 相同：编译当前主模块中的 main。
  tm <- prepareMain
  Just path <- compile cg tm outfile
    | Nothing => throw (InternalError "Code generation produced no output")
  coreLift $ putStrLn ("AXIOM_OUTPUT " ++ path)

checkFile : String -> String -> Maybe (Codegen, String) -> Core ()
checkFile libraryDir inputFile output = do
  c <- newRef Ctxt !initDefs
  s <- newRef Syn initSyntax
  o <- newRef ROpts (defaultOpts (Just inputFile) (REPL InfoLvl) [])
  u <- newRef UST initUState
  setWorkingDir "."
  addExtraDir (libraryDir ++ "/prelude-0.8.0")
  addExtraDir (libraryDir ++ "/base-0.8.0")
  addDataDir (libraryDir ++ "/support")
  namespaceName <- ctxtPathToNS inputFile
  m <- newRef MD (initMetadata (PhysicalIdrSrc namespaceName))
  errors <- buildDeps inputFile
  case errors of
    [] => do
      case output of
        Nothing => pure ()
        Just (cg, outfile) =>
          catch (generate cg outfile) $ \err => do
            -- 可读输出与检查阶段一致，以 "Error:" 开头并带源码位置。
            coreLift $ putStrLn (show !(display err))
            emitDiagnostic "codegen" err
            coreLift (exitWith (ExitFailure 1))
      coreLift (putStrLn "AXIOM_CHECK_ACCEPTED")
    _ => do
      traverse_ (emitDiagnostic "check") errors
      coreLift (exitWith (ExitFailure 1))

-- 常驻模式 ---------------------------------------------------------------

okWith : String -> String
okWith result = "\"ok\":true,\"result\":" ++ result

failWith : String -> String
failWith message = "\"ok\":false,\"error\":" ++ jsonString message

respond : String -> String -> Core ()
respond ident body = coreLift $ putStrLn ("AXIOM_RESPONSE {\"id\":" ++ ident ++ "," ++ body ++ "}")

diagnosticsResult : List String -> String
diagnosticsResult items = "{\"diagnostics\":[" ++ joinBy "," items ++ "]}"

-- 与 REPL 的 :load 结果相同，但入口模块直接在当前上下文中检查：
-- buildDeps 成功后会清空上下文、把入口的 TTC 连同全部导入重新完整读入（约 1 秒），
-- 常驻模式不需要这一步。依赖模块照常增量构建，未改动的复用 TTC。
serveLoad : {auto c : Ref Ctxt Defs} ->
            {auto s : Ref Syn SyntaxInfo} ->
            {auto m : Ref MD Metadata} ->
            {auto u : Ref UST UState} ->
            {auto o : Ref ROpts REPLOpts} ->
            String -> Core (List Error)
serveLoad fname = do
  Right source <- coreLift (readFile fname)
    | Left err => pure [FileErr fname err]
  modIdent <- ctxtPathToNS fname
  mods <- getBuildMods EmptyFC [] fname
  deps <- pure (filter (not . (== modIdent) . buildNS) mods)
  count <- pure (length deps + 1)
  [] <- buildMods EmptyFC 1 count deps
    | errs => pure errs
  clearCtxt
  addPrimitives
  lazyActive True
  setUnboundImplicits True
  put Syn initSyntax
  put UST initUState
  put MD (initMetadata (PhysicalIdrSrc modIdent))
  setMainFile (Just fname)
  -- 删除旧 TTC，强制重新检查入口（否则未改动时会被跳过，上下文里就没有它的定义）。
  ttc <- getTTCFileName fname "ttc"
  _ <- coreLift (removeFile ttc)
  errs <- process (pretty0 (show count ++ "/" ++ show count ++ ":"))
                  (pretty0 (show modIdent) <++> parens (pretty0 fname))
                  fname modIdent
  _ <- emitWarningsAndErrors errs
  setSource source
  pure errs

-- 查询 -------------------------------------------------------------------
-- 位置参数与 Idris 一致：行列从 0 开始，列按字符（码点）计。

-- 带注解的文档转成 {"text":..,"spans":[{"start","end","kind","name"?}]}，
-- start/end 是 text 中的 UTF-16 偏移，方便 JavaScript 直接切片。
utf16Width : Char -> Int
utf16Width c = if ord c > 65535 then 2 else 1

utf16Length : String -> Int
utf16Length s = foldl (\acc, c => acc + utf16Width c) 0 (unpack s)

escapeText : String -> String
escapeText s = fastConcat (map escapeChar (unpack s))

richJson : (ann -> Maybe String) -> Doc ann -> String
richJson spanOf doc = go (layoutPretty defaultLayoutOptions doc) 0 [] [] []
  where
    finish : List String -> List String -> String
    finish text spans = "{\"text\":\"" ++ fastConcat (reverse text)
                     ++ "\",\"spans\":[" ++ joinBy "," (reverse spans) ++ "]}"

    go : SimpleDocStream ann -> Int -> List String -> List (Int, Maybe String) -> List String -> String
    go SEmpty _ text _ spans = finish text spans
    go (SChar c rest) off text stack spans = go rest (off + utf16Width c) (escapeChar c :: text) stack spans
    go (SText _ t rest) off text stack spans = go rest (off + utf16Length t) (escapeText t :: text) stack spans
    go (SLine i rest) off text stack spans
        = go rest (off + 1 + i) (escapeText ("\n" ++ pack (replicate (integerToNat (cast i)) ' ')) :: text) stack spans
    go (SAnnPush a rest) off text stack spans = go rest off text ((off, spanOf a) :: stack) spans
    go (SAnnPop rest) off text ((start, Just body) :: stack) spans
        = let span = "{\"start\":" ++ show start ++ ",\"end\":" ++ show off ++ "," ++ body ++ "}" in
          go rest off text stack (if start < off then span :: spans else spans)
    go (SAnnPop rest) off text (_ :: stack) spans = go rest off text stack spans
    go (SAnnPop rest) off text [] spans = go rest off text [] spans

nameField : Maybe Name -> String
nameField Nothing = ""
nameField (Just n) = ",\"name\":" ++ jsonString (show n)

syntaxSpan : IdrisSyntax -> Maybe String
syntaxSpan Hole = Just "\"kind\":\"hole\""
syntaxSpan (TCon n) = Just ("\"kind\":\"type\"" ++ nameField n)
syntaxSpan (DCon n) = Just ("\"kind\":\"constructor\"" ++ nameField n)
syntaxSpan (Fun n) = Just ("\"kind\":\"function\"" ++ nameField (Just n))
syntaxSpan Bound = Just "\"kind\":\"bound\""
syntaxSpan Keyword = Just "\"kind\":\"keyword\""
syntaxSpan Pragma = Just "\"kind\":\"pragma\""

docSpan : IdrisDocAnn -> Maybe String
docSpan (Syntax syn) = syntaxSpan syn
docSpan _ = Nothing

rangeJson : NonEmptyFC -> String
rangeJson (_, start, end) = "{\"start\":" ++ jsonPos start ++ ",\"end\":" ++ jsonPos end ++ "}"

-- 位置上范围最小的名字。
nameAt : {auto m : Ref MD Metadata} -> FilePos -> Core (Maybe (NonEmptyFC, Name))
nameAt pos = do
  meta <- get MD
  pure $ head' $ sortBy (compare `on` size) $ searchPos pos (nameLocMap meta)
  where
    size : (NonEmptyFC, Name) -> (Int, Int)
    size ((_, (sl, sc), (el, ec)), _) = (el - sl, ec - sc)

-- 局部名字去掉编译器加的修饰（与 REPL 的 :type-at 相同）。
isNamespaced : Name -> Bool
isNamespaced (NS _ _) = True
isNamespaced _ = False

localName : Name -> Name
localName nm@(UN _) = nm
localName nm@(NS _ (UN _)) = nm
localName nm = UN (maybe (Basic (nameRoot nm)) id (userNameRoot nm))

-- 左侧模式变量在绑定处记录的类型里，隐式参数常常还是未解的元变量（显示为 ?_）。
-- 这时改用同一声明内该变量之后的出现处（下一个顶层类型声明之前），那里的类型已经解出。
laterLocalType : {auto c : Ref Ctxt Defs} ->
                 {auto s : Ref Syn SyntaxInfo} ->
                 {auto m : Ref MD Metadata} ->
                 FilePos -> Name -> Core (Maybe ClosedTerm)
laterLocalType pos n = do
  meta <- get MD
  defs <- get Ctxt
  let boundary = head' (sort (filter (> pos) (map (startOf . fst) (tydecls meta))))
  let candidates = sortBy (compare `on` (startOf . fst))
                     (filter (\entry => fst (snd entry) == n && startOf (fst entry) > pos
                                         && maybe True (startOf (fst entry) <) boundary)
                             (names meta))
  firstSolved defs candidates
  where
    startOf : NonEmptyFC -> FilePos
    startOf (_, start, _) = start

    firstSolved : Defs -> List (NonEmptyFC, (Name, Nat, ClosedTerm)) -> Core (Maybe ClosedTerm)
    firstSolved _ [] = pure Nothing
    firstSolved defs ((_, (_, _, ty)) :: rest) = do
      doc <- displayTerm defs ty
      if isInfixOf "?_" (show doc) then firstSolved defs rest else pure (Just ty)

typeAtJson : {auto c : Ref Ctxt Defs} ->
             {auto s : Ref Syn SyntaxInfo} ->
             {auto m : Ref MD Metadata} ->
             {auto o : Ref ROpts REPLOpts} ->
             FilePos -> Core String
typeAtJson pos = do
  Just (nfc, name) <- nameAt pos
    | Nothing => pure "null"
  defs <- get Ctxt
  -- 局部名字优先，因为它会遮蔽同名的全局定义。顶层声明处也会记录一条带命名空间的
  -- 局部条目，那种情况按全局名字处理，才能带上文档。
  local <- findTypeAt (\fc, _ => within pos fc)
  case filter (not . isNamespaced . fst) local of
    Just (n, _, recorded) => do
      bindingDoc <- displayTerm defs recorded
      ty <- if isInfixOf "?_" (show bindingDoc)
               then maybe recorded id <$> laterLocalType pos n
               else pure recorded
      -- 显示归约后的类型：依赖模式匹配在分支里收窄的类型（如 if True then Nat else String）
      -- 归约后才是实际的 Nat。归约前后不同时把原样也返回。
      raw <- displayTerm defs ty
      reduced <- displayTerm defs !(normalise defs Env.empty ty)
      let label = pretty0 (localName n) <++> colon
      let unreduced = if show raw == show reduced then "null" else richJson syntaxSpan (label <++> raw)
      pure $ "{\"name\":" ++ jsonString (show (localName n)) ++ ",\"range\":" ++ rangeJson nfc
          ++ ",\"local\":true,\"type\":" ++ richJson syntaxSpan (label <++> reduced)
          ++ ",\"unreduced\":" ++ unreduced ++ ",\"docs\":null}"
    Nothing => do
      globals <- lookupCtxtName name (gamma defs)
      case globals of
        [] => pure "null"
        gs@((full, _, _) :: _) => do
          tys <- traverse (displayType True defs) gs
          docs <- catch (Just <$> getDocsForName EmptyFC name justUserDoc) (\_ => pure Nothing)
          let docsJson = case docs of
                Nothing => "null"
                Just d => let text = richJson docSpan d in
                          if isPrefixOf "{\"text\":\"\"" text then "null" else text
          pure $ "{\"name\":" ++ jsonString (show full) ++ ",\"range\":" ++ rangeJson nfc
              ++ ",\"local\":false,\"type\":" ++ richJson syntaxSpan (vsep tys)
              ++ ",\"unreduced\":null,\"docs\":" ++ docsJson ++ "}"

definitionJson : {auto c : Ref Ctxt Defs} ->
                 {auto m : Ref MD Metadata} ->
                 FilePos -> Core String
definitionJson pos = do
  Just (_, name) <- nameAt pos
    | Nothing => pure "[]"
  defs <- get Ctxt
  globals <- lookupCtxtName name (gamma defs)
  items <- traverse item globals
  pure ("[" ++ joinBy "," items ++ "]")
  where
    item : (Name, Int, GlobalDef) -> Core String
    item (n, _, gdef) = do
      loc <- locationJson (Just (location gdef))
      pure $ "{\"name\":" ++ jsonString (show n) ++ ",\"location\":" ++ loc ++ "}"

decorationKind : Decoration -> String
decorationKind Comment = "comment"
decorationKind Typ = "type"
decorationKind Function = "function"
decorationKind Data = "constructor"
decorationKind Keyword = "keyword"
decorationKind Bound = "bound"
decorationKind Namespace = "namespace"
decorationKind Postulate = "postulate"
decorationKind Module = "module"

highlightJson : {auto c : Ref Ctxt Defs} ->
                {auto m : Ref MD Metadata} ->
                Core String
highlightJson = do
  meta <- get MD
  decorations <- allSemanticHighlighting meta
  let items = mapMaybe (item (sourceIdent meta)) (toList decorations)
  pure ("[" ++ joinBy "," items ++ "]")
  where
    item : OriginDesc -> ASemanticDecoration -> Maybe String
    item origin ((o, (sl, sc), (el, ec)), deco, n)
        = if o /= origin then Nothing else
          Just $ "[" ++ joinBy "," (map show [sl, sc, el, ec]) ++ "," ++ jsonString (decorationKind deco)
              ++ "," ++ (if deco == Bound then "null" else maybe "null" (jsonString . show) n) ++ "]"

multiplicityName : RigCount -> String
multiplicityName = elimSemi "0" "1" (const "many")

holesJson : {auto c : Ref Ctxt Defs} ->
            {auto s : Ref Syn SyntaxInfo} ->
            Core String
holesJson = do
  defs <- get Ctxt
  names <- getUserHoles
  globals <- concat <$> traverse (\n => lookupCtxtName n (gamma defs)) names
  items <- traverse (item defs) (mapMaybe (\(n, _, gdef) => map (\args => (n, gdef, args)) (isHole gdef)) globals)
  pure ("[" ++ joinBy "," items ++ "]")
  where
    premise : Holes.Premise -> String
    premise p = "{\"name\":" ++ jsonString (show p.name)
             ++ ",\"type\":" ++ richJson syntaxSpan (pretty p.type)
             ++ ",\"multiplicity\":" ++ jsonString (multiplicityName p.multiplicity)
             ++ ",\"implicit\":" ++ (if p.isImplicit then "true" else "false") ++ "}"

    item : Defs -> (Name, GlobalDef, Nat) -> Core String
    item defs (n, gdef, args) = do
      hole <- holeData defs Env.empty n args (type gdef)
      loc <- locationJson (Just (location gdef))
      pure $ "{\"name\":" ++ jsonString (show hole.name) ++ ",\"location\":" ++ loc
          ++ ",\"type\":" ++ richJson syntaxSpan (pretty hole.type)
          ++ ",\"context\":[" ++ joinBy "," (map premise hole.context) ++ "]}"

requireLoaded : {auto o : Ref ROpts REPLOpts} -> String -> Core ()
requireLoaded file = do
  opts <- get ROpts
  when (opts.mainfile /= Just file) $
    throw (GenericMsg EmptyFC ("File is not loaded: " ++ file))

runCommand : {auto c : Ref Ctxt Defs} ->
             {auto s : Ref Syn SyntaxInfo} ->
             {auto m : Ref MD Metadata} ->
             {auto u : Ref UST UState} ->
             {auto o : Ref ROpts REPLOpts} ->
             SExp -> Core String
runCommand (SExpList [SymbolAtom "ping"]) = pure (okWith "null")
runCommand (SExpList [SymbolAtom "timing", IntegerAtom level]) = do
  -- 打开 Idris 自带的分阶段计时日志（输出在本次及之后请求的 output 中），0 关闭。
  setSession ({ logTimings := if level <= 0 then Nothing else Just (integerToNat level) } !getSession)
  pure (okWith "null")
runCommand (SExpList [SymbolAtom "load", StringAtom file]) = do
  errs <- serveLoad file
  items <- traverse (diagnosticJson "check") errs
  pure (okWith (diagnosticsResult items))
runCommand (SExpList [SymbolAtom "type-at", StringAtom file, IntegerAtom line, IntegerAtom col]) = do
  requireLoaded file
  okWith <$> typeAtJson (cast line, cast col)
runCommand (SExpList [SymbolAtom "definition", StringAtom file, IntegerAtom line, IntegerAtom col]) = do
  requireLoaded file
  okWith <$> definitionJson (cast line, cast col)
runCommand (SExpList [SymbolAtom "highlight", StringAtom file]) = do
  requireLoaded file
  okWith <$> highlightJson
runCommand (SExpList [SymbolAtom "holes"]) = okWith <$> holesJson
runCommand _ = pure (failWith "Unknown command")

serveLoop : {auto c : Ref Ctxt Defs} ->
            {auto s : Ref Syn SyntaxInfo} ->
            {auto m : Ref MD Metadata} ->
            {auto u : Ref UST UState} ->
            {auto o : Ref ROpts REPLOpts} ->
            Core ()
serveLoop = do
  line <- coreLift getLine
  -- 宿主从不发送空行；空行表示输入已关闭。
  if line == "" then pure () else do
    case parseSExp line of
      Right (SExpList [IntegerAtom ident, command]) => do
        body <- catch (runCommand command) $ \err => do
          message <- perror (killErrorLoc err)
          pure (failWith (show message))
        respond (show ident) body
      _ => respond "null" (failWith "Malformed request")
    serveLoop

serve : String -> Core ()
serve libraryDir = do
  c <- newRef Ctxt !initDefs
  s <- newRef Syn initSyntax
  o <- newRef ROpts (defaultOpts Nothing (REPL InfoLvl) [])
  u <- newRef UST initUState
  m <- newRef MD (initMetadata (Virtual Interactive))
  setWorkingDir "."
  addExtraDir (libraryDir ++ "/prelude-0.8.0")
  addExtraDir (libraryDir ++ "/base-0.8.0")
  addDataDir (libraryDir ++ "/support")
  coreLift (putStrLn "AXIOM_READY")
  serveLoop

usage : String
usage = "Usage: checker <idris2-0.8.0-library-dir> (<input.idr> [javascript|node <output-file>] | --serve)"

main : IO ()
main = do
  args <- getArgs
  let Just run = parse args
    | Nothing => die usage
  coreRun run
    (\err => die (show err))
    (\result => pure ())
  where
    parse : List String -> Maybe (Core ())
    parse [_, lib, "--serve"] = Just (serve lib)
    parse [_, lib, input] = Just (checkFile lib input Nothing)
    parse [_, lib, input, "javascript", out] = Just (checkFile lib input (Just (codegenJavascript, out)))
    parse [_, lib, input, "node", out] = Just (checkFile lib input (Just (codegenNode, out)))
    parse _ = Nothing
