export function isAssetOption<T extends string>(options: readonly T[], value: unknown): value is T {
  return options.some(option => option === value)
}
