import { resolveVueVersion, type PackageResolution, type ProjectContext, type ProjectPackageContext } from '@daguanren21/vue-doctor-core'
import type { VueComponentUsage } from '@daguanren21/vue-doctor-source'

const builtinExports: Record<string, true> = {
  Transition: true, TransitionGroup: true, KeepAlive: true, Teleport: true, Suspense: true
}
const reservedTags: Record<string, true> = {
  ...builtinExports,
  transition: true, 'transition-group': true, 'keep-alive': true, teleport: true, suspense: true
}

export function indexTargetPackages(projectContext: ProjectContext | undefined) {
  const owners = new Map<string, ProjectPackageContext>()
  for (const pkg of projectContext?.packages ?? []) {
    for (const file of pkg.targetFiles) if (!owners.has(file)) owners.set(file, pkg)
  }
  return owners
}

/** A same-named import is not proof of ownership when compiler precedence is unknown. */
export function frameworkComponentOwnership(
  usage: VueComponentUsage,
  owner: ProjectPackageContext | undefined
): 'framework' | 'unresolved' | 'other' {
  // Vue 3 resolves these exact compiler-reserved tags before setup bindings and
  // registrations. A static `is="vue:Other"` redirect precedes that resolution.
  const redirect = usage.props.find((prop) => prop.name === 'is' && prop.kind === 'static' && prop.value?.startsWith('vue:'))?.value?.slice(4)
  const reserved = Object.hasOwn(reservedTags, redirect ?? usage.tag)
  if (redirect !== undefined && !reserved) return 'other'
  const origin = usage.origin
  const importedPackage = origin?.kind === 'direct-import' && origin.templateBinding && !origin.package?.subpath
    && Object.hasOwn(builtinExports, origin.importedName ?? '') ? origin.package?.packageName : undefined
  if (!reserved && !importedPackage) return 'other'
  const inventory = owner?.inventory
  const major = inventory?.vue?.canonicalName === 'vue' ? resolveVueVersion(inventory.vue.installedVersion)?.major : undefined
  if (reserved && major === undefined) return 'unresolved'
  if (!inventory || major !== 3) return 'other'
  if (reserved) return 'framework'
  if (!importedPackage) return 'other'
  const identity = inventory.packages[importedPackage]
    ?? Object.values(inventory.packages).find((item) => item.importRoots.includes(importedPackage))
  return isVue3(identity) && identity.importRoots.includes(importedPackage) ? 'framework' : 'other'
}

function isVue3(identity: PackageResolution | undefined): identity is PackageResolution {
  return identity?.canonicalName === 'vue'
    && resolveVueVersion(identity.installedVersion)?.major === 3
}
