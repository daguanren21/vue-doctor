export type SourceDiscoveryIssueKind =
  | 'root-unavailable'
  | 'scope-not-found'
  | 'scope-unreadable'
  | 'scope-outside-root'
  | 'scope-ignored'
  | 'directory-unreadable'

export interface SourceDiscoveryIssue {
  kind: SourceDiscoveryIssueKind
  path: string
  message: string
}

/** Stable source selection shared by diagnostics, context extraction and sessions. */
export interface TargetFiles {
  root: string
  scope?: string | string[]
  requestedFiles?: readonly string[]
  files: string[]
  issues: SourceDiscoveryIssue[]
}

export interface SourceLocation {
  /** One-based source line. */
  line: number
  /** One-based source column. */
  column: number
}

export interface SourceDocument {
  file: string
  text: string
  /** The text cannot be safely passed to external analyzers; parse errors remain separate. */
  textUnavailable?: 'read-failed' | 'invalid-encoding'
  language: string
  blocks: SourceDocumentBlock[]
  errors: Array<{ message: string; line?: number; column?: number }>
  structuralFailures?: SourceStructuralFailure[]
}

export interface SourceDocumentBlock {
  kind: 'template' | 'script' | 'style' | 'document'
  lang: string
  content: string
  loc: SourceLocation
  start: number
  end: number
  attributes: Record<string, string | boolean>
}

/** SFC descriptor failures, separate from a script or template parser's syntax support. */
export interface SourceStructuralFailure {
  /** Omission means the failure could not be restricted to a single block kind. */
  block?: SourceBlockKind
  message: string
  line?: number
  column?: number
}

export interface AnalyzeSourceTextOptions {
  includeNativeElements?: boolean
  resolveConstants?: boolean
}

/** Analysis shared with rule packs, without parser state or prepared documents. */
export interface SourceAnalysisResult {
  fileResult: VueSourceFileResult
  components: VueComponentUsage[]
  globalPlugins: VueGlobalPluginUsage[]
}

export interface SourceAnalysisFact {
  file: string
  options: AnalyzeSourceTextOptions
  analysis: SourceAnalysisResult
}

export type StaticValue = string | number | boolean | null | StaticValue[] | { [key: string]: StaticValue }

export interface StaticKnowledge {
  value?: StaticValue
  properties?: Record<string, StaticKnowledge>
  elements?: StaticKnowledge[]
  complete: boolean
}

export interface VuePropUsage {
  name: string
  kind: 'static' | 'dynamic' | 'boolean'
  value?: string
  expression?: string
  /** Literal binding value; absent when evaluating the expression would require runtime state. */
  staticValue?: StaticValue
  /** Conservative syntax/lexical evidence, including partially known objects and arrays. */
  staticEvidence?: StaticKnowledge
  loc: SourceLocation
}

export interface VuePropSpreadUsage {
  expression?: string
  loc: SourceLocation
}

export interface VueEventUsage {
  name: string
  modifiers: string[]
  expression?: string
  handler?: VueEventHandlerSignature
  loc: SourceLocation
}

export interface VueEventHandlerSignature {
  kind: 'inline' | 'reference'
  parameters: string[]
  minArity?: number
  maxArity?: number | null
  /** `ignored` proves the handler never reads or forwards emitted arguments. */
  payloadUsage?: 'ignored' | 'unknown'
}

export type SourceBlockKind = 'template' | 'script' | 'script-setup'

export interface SourceBlockResult {
  kind: SourceBlockKind
  status: 'available' | 'absent' | 'failed'
  lang?: string
  message?: string
}

export interface VueSourceFileResult {
  file: string
  blocks: SourceBlockResult[]
}

export interface VuePackageReference {
  specifier: string
  packageName: string
  subpath?: string
}

export interface VueModelUsage {
  argument?: string
  expression?: string
  modifiers: string[]
  loc: SourceLocation
}

export interface VueSlotUsage {
  name: string
  expression?: string
  loc: SourceLocation
}

export interface VueDirectiveUsage {
  name: string
  argument?: string
  modifiers: string[]
  expression?: string
  /** Opt-in lexical evidence, subject to the same mutation and shadowing rules as props. */
  staticEvidence?: StaticKnowledge
  loc: SourceLocation
}

export interface VueComponentOrigin {
  kind: 'direct-import' | 'local-import' | 'global-plugin' | 'unique-contract-match'
  package?: VuePackageReference
  importedName?: string
  /** Original static import specifier, including project-local aliases. */
  importSource?: string
  /** Proven template exposure, not merely a matching import elsewhere in the script. */
  templateBinding?: 'script-setup' | 'components-option'
}

export interface VueGlobalPluginUsage {
  file: string
  package: VuePackageReference
  localName: string
  /** Application identity established from a real Vue bootstrap entry. */
  applicationId?: string
}

export interface VueComponentUsage {
  file: string
  /** Application identity assigned from the entry import graph. */
  applicationId?: string
  tag: string
  componentName: string
  loc: SourceLocation
  /** Closest enclosing component in this file, excluding native element wrappers. */
  parent?: SourceLocation
  /** Opt-in native button child syntax; unknown content is never treated as icon-only. */
  childContent?: 'text' | 'graphic-only' | 'empty' | 'unknown'
  props: VuePropUsage[]
  propSpreads: VuePropSpreadUsage[]
  events: VueEventUsage[]
  models: VueModelUsage[]
  slots: VueSlotUsage[]
  directives: VueDirectiveUsage[]
  origin?: VueComponentOrigin
}

export interface VueSourceUsageReport {
  root: string
  files: string[]
  /** Discovery failures are separate from a valid request that selects zero files. */
  discoveryIssues?: SourceDiscoveryIssue[]
  components: VueComponentUsage[]
  globalPlugins: VueGlobalPluginUsage[]
  fileResults: VueSourceFileResult[]
}
