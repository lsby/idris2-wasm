from pathlib import Path
import sys

if len(sys.argv) != 2:
    raise SystemExit('Usage: prepare-program.py <idris-program-directory>')

root = Path(sys.argv[1])
source = (root / 'checker-generated.ss').read_text(encoding='utf-8')
marker = '(let ()\n#!chezscheme'
start = source.find(marker)
if start == -1:
    raise SystemExit(f'找不到 Idris 生成的 Scheme 程序主体：{root / "checker-generated.ss"}')
body = source[start:]
program = '''(import (chezscheme))
(suppress-greeting #t)
(scheme-start (lambda args
  (command-line (cons "checker" args))
  (command-line-arguments args)
''' + body + '\n))\n'
(root / 'checker-static.ss').write_text(program, encoding='utf-8')
(root / 'ffi-probe.ss').write_text('''(import (chezscheme))
(suppress-greeting #t)
(scheme-start (lambda args
  (let ([s ((foreign-procedure "idris2_strerror" (int) string) 0)])
    (unless (string? s) (error 'probe "strerror failed")))
  (let ([f ((foreign-procedure "idris2_stderr" () void*))])
    (let ([r ((foreign-procedure "idris2_writeLine" (void* string) int) f "FFI 你好\\n")])
      (unless (>= r 0) (error 'probe "writeLine failed"))))
  (let ([s ((foreign-procedure "probe_utf8" () string))])
    (unless (= (string-length s) 2) (error 'probe "UTF-8 bridge failed")))
  (unless (= (string-length "😀") 1) (error 'probe "Unicode mismatch"))
  (display "CHEZ_FFI_ACCEPTED") (newline)))
''', encoding='utf-8')
