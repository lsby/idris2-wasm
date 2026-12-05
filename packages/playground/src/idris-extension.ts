import { ExtensionHostKind, registerExtension } from '@codingame/monaco-vscode-api/extensions'

function jsonDataUrl(value: unknown): string {
  return `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(value))}`
}

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

const IDRIS_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><text x="8" y="13" text-anchor="middle" font-family="Georgia,serif" font-weight="bold" font-size="14" fill="#c586c0">λ</text></svg>`
const FILE_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="#c5c5c5" stroke-width="1.2"><path d="M4 2h5l3 3v9H4z"/><path d="M9 2v3h3"/></svg>`
const FOLDER_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="#dcb67a"><path d="M1.5 3A1.5 1.5 0 0 1 3 1.5h3.2l1.3 1.5H13A1.5 1.5 0 0 1 14.5 4.5v8A1.5 1.5 0 0 1 13 14H3a1.5 1.5 0 0 1-1.5-1.5V3z"/></svg>`
const FOLDER_OPEN_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="#dcb67a"><path d="M1.5 3A1.5 1.5 0 0 1 3 1.5h3.2l1.3 1.5H13A1.5 1.5 0 0 1 14.5 4.5V6H2.8L1.5 12.5V3z"/><path d="M2.8 7h12.2l-1.5 6.5H1.5z" opacity="0.85"/></svg>`

const IDRIS_ICON_THEME = {
  hidesExplorerArrows: false,
  iconDefinitions: {
    _file: { iconPath: './file.svg' },
    _folder: { iconPath: './folder.svg' },
    _folder_open: { iconPath: './folder-open.svg' },
    _idris: { iconPath: './idris.svg' },
  },
  file: '_file',
  folder: '_folder',
  folderExpanded: '_folder_open',
  fileExtensions: {
    idr: '_idris',
    ipkg: '_idris',
  },
  languageIds: {
    idris: '_idris',
    'idris-ipkg': '_idris',
  },
}

const LANGUAGE_CONFIG = {
  comments: {
    lineComment: '--',
    blockComment: ['{-', '-}'],
  },
  brackets: [
    ['{', '}'],
    ['[', ']'],
    ['(', ')'],
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"' },
    { open: '{-', close: '-}' },
  ],
  surroundingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"' },
  ],
}

const IDRIS_TM_GRAMMAR = {
  $schema: 'https://raw.githubusercontent.com/martinring/tmlanguage/master/tmlanguage.json',
  name: 'Idris',
  scopeName: 'source.idris',
  patterns: [
    { include: '#comments' },
    { include: '#strings' },
    { include: '#chars' },
    { include: '#holes' },
    { include: '#pragmas' },
    { include: '#keywords' },
    { include: '#numbers' },
    { include: '#types' },
    { include: '#operators' },
  ],
  repository: {
    comments: {
      patterns: [
        {
          name: 'comment.line.documentation.idris',
          match: '\\|\\|\\|.*$',
        },
        {
          name: 'comment.line.double-dash.idris',
          match: '--.*$',
        },
        {
          name: 'comment.block.idris',
          begin: '\\{-',
          end: '-\\}',
        },
      ],
    },
    strings: {
      name: 'string.quoted.double.idris',
      begin: '"',
      end: '"',
      patterns: [
        {
          name: 'constant.character.escape.idris',
          match: '\\\\.',
        },
      ],
    },
    chars: {
      name: 'string.quoted.single.idris',
      match: "'([^'\\\\]|\\\\.)'",
    },
    holes: {
      name: 'variable.other.hole.idris',
      match: '\\?[a-zA-Z_][\\w\']*',
    },
    pragmas: {
      name: 'meta.preprocessor.idris',
      match: '%[a-z_]+',
    },
    keywords: {
      name: 'keyword.control.idris',
      match:
        '\\b(module|import|public|export|private|data|record|interface|implementation|where|let|in|case|of|if|then|else|do|with|namespace|parameters|mutual|total|partial|covering|constructor|auto|default|impossible|rewrite|forall|infixl|infixr|infix|prefix|using)\\b',
    },
    numbers: {
      name: 'constant.numeric.idris',
      match: '\\b\\d+(\\.\\d+)?\\b',
    },
    types: {
      name: 'entity.name.type.idris',
      match: "\\b[A-Z][\\w']*\\b",
    },
    operators: {
      name: 'keyword.operator.idris',
      match: '[:=\\->|\\\\.]+',
    },
  },
}

const IPKG_TM_GRAMMAR = {
  $schema: 'https://raw.githubusercontent.com/martinring/tmlanguage/master/tmlanguage.json',
  name: 'Idris Package',
  scopeName: 'source.idris-ipkg',
  patterns: [
    {
      name: 'comment.line.double-dash.idris-ipkg',
      match: '--.*$',
    },
    {
      name: 'string.quoted.double.idris-ipkg',
      begin: '"',
      end: '"',
    },
    {
      name: 'keyword.control.idris-ipkg',
      match: '\\b(package|version|authors|maintainers|license|brief|readme|homepage|sourceloc|bugtracker|depends|modules|main|executable|opts|sourcedir|builddir|outputdir|prebuild|postbuild|preinstall|postinstall|preclean|postclean)\\b',
    },
    {
      name: 'constant.numeric.idris-ipkg',
      match: '\\b\\d+(\\.\\d+)*\\b',
    },
  ],
}

/**
 * 注册 Idris 2 语言（含 .ipkg）、TextMate 语法高亮与文件图标主题，并应用默认主题。
 */
export async function registerIdrisLanguageExtension(): Promise<void> {
  const extension = registerExtension(
    {
      name: 'idris2-language',
      publisher: 'idris2-wasm',
      version: '0.8.0',
      engines: {
        vscode: '*',
      },
      contributes: {
        languages: [
          {
            id: 'idris',
            aliases: ['Idris', 'idris'],
            extensions: ['.idr'],
            configuration: './language-configuration.json',
          },
          {
            id: 'idris-ipkg',
            aliases: ['Idris Package', 'idris-ipkg'],
            extensions: ['.ipkg'],
            configuration: './language-configuration.json',
          },
        ],
        grammars: [
          {
            language: 'idris',
            scopeName: 'source.idris',
            path: './syntaxes/idris.tmLanguage.json',
          },
          {
            language: 'idris-ipkg',
            scopeName: 'source.idris-ipkg',
            path: './syntaxes/ipkg.tmLanguage.json',
          },
        ],
        iconThemes: [
          {
            id: 'idris-icons',
            label: 'Idris Icons',
            path: './icons/idris-icon-theme.json',
          },
        ],
      },
    },
    ExtensionHostKind.LocalProcess,
  )

  extension.registerFileUrl('language-configuration.json', jsonDataUrl(LANGUAGE_CONFIG), { mimeType: 'application/json' })
  extension.registerFileUrl('syntaxes/idris.tmLanguage.json', jsonDataUrl(IDRIS_TM_GRAMMAR), { mimeType: 'application/json' })
  extension.registerFileUrl('syntaxes/ipkg.tmLanguage.json', jsonDataUrl(IPKG_TM_GRAMMAR), { mimeType: 'application/json' })
  extension.registerFileUrl('icons/idris-icon-theme.json', jsonDataUrl(IDRIS_ICON_THEME), { mimeType: 'application/json' })
  extension.registerFileUrl('icons/idris.svg', svgDataUrl(IDRIS_ICON_SVG), { mimeType: 'image/svg+xml' })
  extension.registerFileUrl('icons/file.svg', svgDataUrl(FILE_ICON_SVG), { mimeType: 'image/svg+xml' })
  extension.registerFileUrl('icons/folder.svg', svgDataUrl(FOLDER_ICON_SVG), { mimeType: 'image/svg+xml' })
  extension.registerFileUrl('icons/folder-open.svg', svgDataUrl(FOLDER_OPEN_ICON_SVG), { mimeType: 'image/svg+xml' })
  await extension.whenReady()

  const api = await extension.getApi()
  const workbenchConfig = api.workspace.getConfiguration('workbench')
  await workbenchConfig.update('iconTheme', 'idris-icons', true)
  const currentTheme = workbenchConfig.get<string>('colorTheme')
  if (!currentTheme || currentTheme === 'Default Dark Modern') {
    await workbenchConfig.update('colorTheme', 'Dark+', true)
  }
}
