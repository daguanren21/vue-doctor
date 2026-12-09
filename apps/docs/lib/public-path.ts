// Next prefixes routed links; raw browser URLs need the same build-time mount point.
export const publicPath = (path: `/${string}`) => `${process.env.DOCS_BASE_PATH}${path}`
