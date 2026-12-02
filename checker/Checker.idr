module Checker

import Compiler.Common
import Core.AutoSearch
import Core.Context
import Core.Core
import Core.Directory
import Core.InitPrimitives
import Core.Metadata
import Core.Unify
import Idris.ModTree
import Idris.REPL.Opts
import Idris.Syntax
import System

%default covering

checkFile : String -> String -> Core ()
checkFile libraryDir inputFile = do
  c <- newRef Ctxt !initDefs
  s <- newRef Syn initSyntax
  o <- newRef ROpts (defaultOpts (Just inputFile) (REPL InfoLvl) [])
  u <- newRef UST initUState
  setWorkingDir "."
  addExtraDir (libraryDir ++ "/prelude-0.8.0")
  addExtraDir (libraryDir ++ "/base-0.8.0")
  namespaceName <- ctxtPathToNS inputFile
  m <- newRef MD (initMetadata (PhysicalIdrSrc namespaceName))
  errors <- buildDeps inputFile
  case errors of
    [] => coreLift (putStrLn "AXIOM_CHECK_ACCEPTED")
    _ => coreLift (exitWith (ExitFailure 1))

main : IO ()
main = do
  [_, libraryDir, inputFile] <- getArgs
    | _ => die "Usage: checker <idris2-0.8.0-library-dir> <input.idr>"
  coreRun (checkFile libraryDir inputFile)
    (\err => die (show err))
    (\result => pure ())
