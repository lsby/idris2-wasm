export type IpkgConfig = {
  packageName: string | null
  version: string | null
  sourcedir: string
  main: string | null
  executable: string | null
  modules: string[]
  depends: string[]
  opts: string | null
  lines: {
    main?: number
    depends?: number
    sourcedir?: number
  }
}

export type ProjectConfigResult = {
  ipkgFile: string | null
  packageName: string | null
  version: string | null
  sourcedir: string
  main: string
  mainFile: string
  executable: string | null
  depends: string[]
  opts: string | null
}

function unquote(raw: string): string {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function stripLineComment(line: string): string {
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"' && line[i - 1] !== '\\') {
      inQuotes = !inQuotes
    } else if (!inQuotes && ch === '-' && line[i + 1] === '-') {
      return line.slice(0, i)
    }
  }
  return line
}

function normalizeSourceDir(raw: string): string {
  const cleaned = unquote(raw).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '')
  return cleaned === '' ? '.' : cleaned
}

function splitList(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => unquote(item).trim())
    .filter((item) => item.length > 0)
}

export function parseIpkg(text: string): IpkgConfig {
  const config: IpkgConfig = {
    packageName: null,
    version: null,
    sourcedir: '.',
    main: null,
    executable: null,
    modules: [],
    depends: [],
    opts: null,
    lines: {},
  }

  const rawLines = text.split(/\r?\n/)
  let activeListField: 'modules' | 'depends' | null = null

  for (let i = 0; i < rawLines.length; i++) {
    const line = stripLineComment(rawLines[i] ?? '').trim()
    if (line === '') continue

    const pkgMatch = /^package\s+([A-Za-z0-9_.-]+)$/.exec(line)
    if (pkgMatch) {
      config.packageName = pkgMatch[1] ?? null
      activeListField = null
      continue
    }

    const kvMatch = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (kvMatch) {
      const key = kvMatch[1]?.toLowerCase() ?? ''
      const value = kvMatch[2] ?? ''
      activeListField = null

      switch (key) {
        case 'version':
          config.version = unquote(value)
          break
        case 'sourcedir':
          config.sourcedir = normalizeSourceDir(value)
          config.lines.sourcedir = i
          break
        case 'main':
          config.main = unquote(value)
          config.lines.main = i
          break
        case 'executable':
          config.executable = unquote(value)
          break
        case 'opts':
          config.opts = unquote(value)
          break
        case 'modules':
          config.modules.push(...splitList(value))
          activeListField = 'modules'
          break
        case 'depends':
          config.depends.push(
            ...splitList(value).map((dep) => dep.split(/\s+/)[0] ?? dep),
          )
          config.lines.depends = i
          break
      }
      continue
    }

    if (activeListField && (line.startsWith(',') || !line.includes('='))) {
      const items = splitList(line.replace(/^,+/, ''))
      if (activeListField === 'modules') {
        config.modules.push(...items)
      } else {
        config.depends.push(...items.map((dep) => dep.split(/\s+/)[0] ?? dep))
      }
    } else {
      activeListField = null
    }
  }

  return config
}

export function resolveIpkgMainFile(config: Pick<IpkgConfig, 'sourcedir' | 'main'>): string {
  const mod = config.main && config.main !== '' ? config.main : 'Main'
  const rel = `${mod.replace(/\./g, '/')}.idr`
  return config.sourcedir !== '.' ? `${config.sourcedir}/${rel}` : rel
}
