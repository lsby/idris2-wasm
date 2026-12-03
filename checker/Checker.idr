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
import Core.TT
import Core.Unify
import Data.String
import Idris.Desugar
import Idris.Error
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
