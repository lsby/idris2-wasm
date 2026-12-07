#include "scheme.h"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include "idris_support.h"
#include "idris_directory.h"
#include "idris_file.h"
#include "idris_memory.h"
#include "idris_system.h"
#include "idris_term.h"

static void idris_wasm_putchar(uint32_t c) { (void)putchar((int)c); }
static char *probe_utf8(void) { return "你好"; }
#define REG(name) Sforeign_symbol(#name, (void *)(name))
void idris_wasm_init(void) {
  REG(exit); REG(fflush); REG(getchar); REG(getenv);
  Sforeign_symbol("putchar", (void *)idris_wasm_putchar);
  REG(idris2_changeDir); REG(idris2_chmod); REG(idris2_closeDir);
  REG(idris2_closeFile); REG(idris2_createDir); REG(idris2_currentDirectory);
  REG(idris2_eof); REG(idris2_fileErrno); REG(idris2_fileError);
  REG(idris2_fileSize); REG(idris2_fileTime);
  REG(idris2_filetimeAccessTimeNsec); REG(idris2_filetimeAccessTimeSec);
  REG(idris2_filetimeModifiedTimeNsec); REG(idris2_filetimeModifiedTimeSec);
  REG(idris2_filetimeStatusTimeNsec); REG(idris2_filetimeStatusTimeSec);
  REG(idris2_free); REG(idris2_getStr); REG(idris2_getString);
  REG(idris2_getTermCols); REG(idris2_isNull); REG(idris2_openDir);
  REG(idris2_openFile); REG(idris2_pclose); REG(idris2_popen);
  REG(idris2_putStr); REG(idris2_readBufferData); REG(idris2_readLine);
  REG(idris2_removeFile); REG(idris2_seekLine); REG(idris2_stderr); REG(idris2_stdout);
  REG(idris2_strerror); REG(idris2_system); REG(idris2_writeBufferData);
  REG(idris2_writeLine);
  REG(probe_utf8);
}
