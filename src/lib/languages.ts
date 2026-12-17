import type { Extension } from "@codemirror/state";

type Load = () => Promise<Extension>;

const legacy = (load: () => Promise<unknown>, pick: string): Load => async () => {
  const [{ StreamLanguage }, mode] = await Promise.all([import("@codemirror/language"), load()]);
  return StreamLanguage.define((mode as Record<string, Parameters<typeof StreamLanguage.define>[0]>)[pick]!);
};
const script = (options: { jsx?: boolean; typescript?: boolean }): Load => () => import("@codemirror/lang-javascript").then((m) => m.javascript(options));
const clike = (pick: string) => legacy(() => import("@codemirror/legacy-modes/mode/clike"), pick);

/** Each language is its own chunk, so only the ones you open are ever loaded. */
const LANGUAGES = {
  js: script({ jsx: true }),
  ts: script({ typescript: true }),
  tsx: script({ jsx: true, typescript: true }),
  json: () => import("@codemirror/lang-json").then((m) => m.json()),
  css: () => import("@codemirror/lang-css").then((m) => m.css()),
  html: () => import("@codemirror/lang-html").then((m) => m.html()),
  markdown: () => import("@codemirror/lang-markdown").then((m) => m.markdown()),
  python: () => import("@codemirror/lang-python").then((m) => m.python()),
  rust: () => import("@codemirror/lang-rust").then((m) => m.rust()),
  cpp: () => import("@codemirror/lang-cpp").then((m) => m.cpp()),
  java: () => import("@codemirror/lang-java").then((m) => m.java()),
  go: () => import("@codemirror/lang-go").then((m) => m.go()),
  php: () => import("@codemirror/lang-php").then((m) => m.php()),
  sql: () => import("@codemirror/lang-sql").then((m) => m.sql()),
  yaml: () => import("@codemirror/lang-yaml").then((m) => m.yaml()),
  xml: () => import("@codemirror/lang-xml").then((m) => m.xml()),
  shell: legacy(() => import("@codemirror/legacy-modes/mode/shell"), "shell"),
  toml: legacy(() => import("@codemirror/legacy-modes/mode/toml"), "toml"),
  dockerfile: legacy(() => import("@codemirror/legacy-modes/mode/dockerfile"), "dockerFile"),
  ruby: legacy(() => import("@codemirror/legacy-modes/mode/ruby"), "ruby"),
  swift: legacy(() => import("@codemirror/legacy-modes/mode/swift"), "swift"),
  lua: legacy(() => import("@codemirror/legacy-modes/mode/lua"), "lua"),
  properties: legacy(() => import("@codemirror/legacy-modes/mode/properties"), "properties"),
  kotlin: clike("kotlin"),
  csharp: clike("csharp"),
  scala: clike("scala"),
  dart: clike("dart"),
} satisfies Record<string, Load>;

export type LanguageId = keyof typeof LANGUAGES;

const EXTENSIONS: Record<string, LanguageId> = {
  js: "js", jsx: "js", mjs: "js", cjs: "js", ts: "ts", mts: "ts", cts: "ts", tsx: "tsx",
  json: "json", jsonc: "json", webmanifest: "json", css: "css", scss: "css", less: "css",
  html: "html", htm: "html", vue: "html", svelte: "html", astro: "html", md: "markdown", mdx: "markdown", markdown: "markdown",
  py: "python", pyi: "python", rs: "rust", c: "cpp", h: "cpp", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", ino: "cpp",
  java: "java", go: "go", php: "php", sql: "sql", yml: "yaml", yaml: "yaml", xml: "xml", svg: "xml", plist: "xml",
  sh: "shell", bash: "shell", zsh: "shell", fish: "shell", toml: "toml", rb: "ruby", swift: "swift", lua: "lua",
  ini: "properties", conf: "properties", properties: "properties", env: "properties",
  kt: "kotlin", kts: "kotlin", cs: "csharp", scala: "scala", dart: "dart",
};

const NAMES: Record<string, LanguageId> = {
  dockerfile: "dockerfile", containerfile: "dockerfile", "cargo.lock": "toml", gemfile: "ruby", rakefile: "ruby",
  ".bashrc": "shell", ".zshrc": "shell", ".profile": "shell", ".bash_profile": "shell", ".env": "properties", ".editorconfig": "properties", ".gitconfig": "properties",
};

export function languageOf(path: string): LanguageId | null {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const dot = name.lastIndexOf(".");
  return NAMES[name] ?? (dot > 0 ? EXTENSIONS[name.slice(dot + 1)] : undefined) ?? null;
}

export const loadLanguage = (id: LanguageId): Promise<Extension> => LANGUAGES[id]();
