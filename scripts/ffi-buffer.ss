(import (chezscheme))
(suppress-greeting #t)
(scheme-start
  (lambda args
    (let* ([open-file (foreign-procedure "idris2_openFile" (string string) void*)]
           [close-file (foreign-procedure "idris2_closeFile" (void*) void)]
           [read-buffer (foreign-procedure "idris2_readBufferData" (void* u8* int int) int)]
           [write-buffer (foreign-procedure "idris2_writeBufferData" (void* u8* int int) int)]
           [buffer (make-bytevector 4 0)]
           [input (open-file "/input.bin" "rb")])
      (unless (= (read-buffer input buffer 1 2) 2)
        (error 'ffi-buffer "read count"))
      (close-file input)
      (unless (equal? buffer #vu8(0 10 20 0))
        (error 'ffi-buffer "read offset or pointer"))
      (let ([output (open-file "/output.bin" "wb")])
        (unless (= (write-buffer output buffer 1 2) 2)
          (error 'ffi-buffer "write count"))
        (close-file output))
      (display "CHEZ_BUFFER_ACCEPTED")
      (newline))))
