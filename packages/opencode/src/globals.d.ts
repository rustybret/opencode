export {}

declare global {
  // Used by @ai-sdk/provider / ai to suppress warning logs on stdout.
  var AI_SDK_LOG_WARNINGS: boolean | undefined
}
