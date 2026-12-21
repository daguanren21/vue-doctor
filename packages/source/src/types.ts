import type {
  SourceAnalysisResult,
  SourceBlockResult,
  SourceDiscoveryIssue,
  SourceDocument,
  SourceDocumentBlock,
  SourceStructuralFailure,
  TargetFiles,
  VueGlobalPluginUsage
} from '@daguanren21/vue-doctor-core'

export type {
  AnalyzeSourceTextOptions,
  SourceAnalysisFact,
  SourceBlockKind,
  SourceBlockResult,
  SourceDiscoveryIssue,
  SourceDiscoveryIssueKind,
  SourceDocument,
  SourceDocumentBlock,
  SourceLocation,
  SourceStructuralFailure,
  StaticKnowledge,
  StaticValue,
  TargetFiles,
  VueComponentOrigin,
  VueComponentUsage,
  VueDirectiveUsage,
  VueEventHandlerSignature,
  VueEventUsage,
  VueGlobalPluginUsage,
  VueModelUsage,
  VuePackageReference,
  VuePropSpreadUsage,
  VuePropUsage,
  VueSlotUsage,
  VueSourceFileResult,
  VueSourceUsageReport
} from '@daguanren21/vue-doctor-core'

export interface ParsedVueSource {
  blocks: SourceBlockResult[]
  templateAst?: unknown
  templateSource?: string
  scriptPrograms: unknown[]
  /** Compact descriptor facts reused by document consumers without a second SFC parse. */
  document: ParsedVueDocument
}

export interface ParsedVueDocument {
  blocks: SourceDocumentBlock[]
  errors: Array<{ message: string; line?: number; column?: number }>
  structuralFailures?: SourceStructuralFailure[]
}

export interface ScannedVueSourceFile {
  file: string
  source: string
  parsed: ParsedVueSource
}

export interface AnalyzedSourceFile extends SourceAnalysisResult {
  parsed?: ParsedVueSource
  preparedDocument: Omit<SourceDocument, 'text'>
}

export interface ScanVueSourceUsageOptions {
  root?: string
  scope?: string | string[]
  /** Observe the already-parsed SFC without triggering a second parser pass. */
  onVueFile?: (file: ScannedVueSourceFile) => void
}

export interface SourceDiscoveryResult {
  files: string[]
  issues: SourceDiscoveryIssue[]
}

export interface DiscoverTargetFilesOptions {
  root?: string
  scope?: string | string[]
  files?: readonly string[]
  extensions?: readonly string[]
}

export interface ReadSourceDocumentsOptions {
  scope?: string | string[]
  /** Exact root-relative or absolute file allowlist restricted to the effective scope. */
  files?: readonly string[]
  extensions?: readonly string[]
  /** Authoritative target selection resolved by the current Doctor run. */
  targetFiles?: TargetFiles
  /** Authoritative text snapshot for this run; missing entries must not be read again. */
  sourceTexts?: ReadonlyMap<string, string>
  /** Original snapshot read failures, retained for unavailable documents. */
  readFailures?: ReadonlyMap<string, unknown>
  /** Files whose shared bytes were not valid UTF-8. */
  invalidEncodingFiles?: ReadonlySet<string>
  /** Parsed SFC facts already produced by source analysis. */
  parsedVueSources?: ReadonlyMap<string, ParsedVueSource>
  /** Compact document facts already produced by source analysis. */
  preparedDocuments?: ReadonlyMap<string, Omit<SourceDocument, 'text'>>
}

export interface SourceApplicationFact {
  file: string
  framework: 'vue3' | 'vue2.7'
  appLocalName: string
  rootComponentImport?: string
  rootComponentLocalName?: string
  /** Exact verified Vue 2 runtime import used by this root's constructor. */
  vueConstructorImport?: string
  plugins: VueGlobalPluginUsage[]
}

export interface SourceGlobImport {
  patterns: string[]
  eager: boolean
}

export interface SourceModuleContext {
  file: string
  imports: string[]
  /** Top-level runtime imports/re-exports; lazy or conditional loads cannot prove plugin installation. */
  eagerImports?: string[]
  /** Literal import.meta.glob module candidates, separate from eagerly executed imports. */
  globImports?: SourceGlobImport[]
  unresolvedImports: string[]
  applications: SourceApplicationFact[]
  /** Constructor-global registrations are not application roots. */
  vueConstructorPlugins?: Array<{ constructorImport: string; plugins: VueGlobalPluginUsage[] }>
  errors: string[]
}
