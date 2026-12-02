(import (chezscheme))

(define args (command-line-arguments))
(unless (= (length args) 3)
  (error 'compile-threaded "expected the tpb32l xpatch path, Scheme source, and output basename"))
(load (car args))

(define object-file (string-append (caddr args) ".so"))
(define boot-file (string-append (caddr args) ".boot"))
(parameterize ([optimize-level 2])
  (compile-file (cadr args) object-file)
  (make-boot-file boot-file '("petite") object-file))
