import type { DoctorDiagnosticDomain, DoctorDomainCoverageStatus } from '@daguanren21/vue-doctor-core'
import type { InspectorMessages } from '../i18n'

export function domainLabel(domain: DoctorDiagnosticDomain, labels: InspectorMessages): string {
  return {
    'component-library': labels.componentLibrary,
    styles: labels.styles,
    interaction: labels.interaction,
    vue: labels.vueWriting,
    typescript: labels.typescript,
    vite: labels.vite,
    conventions: labels.conventions,
    unclassified: labels.unclassified
  }[domain]
}

export function domainStatusLabel(status: DoctorDomainCoverageStatus, labels: InspectorMessages): string {
  return {
    'not-covered': labels.domainNotCovered,
    'not-reported': labels.domainNotReported,
    partial: labels.domainPartial,
    complete: labels.domainComplete
  }[status]
}
