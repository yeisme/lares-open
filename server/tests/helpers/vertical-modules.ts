/** Scope a flag override to one test, including assertion failures. */
export function verticalModuleFlag(value: string | undefined) {
  const previous = process.env.LARES_ENABLE_VERTICAL_MODULES;
  if (value === undefined) delete process.env.LARES_ENABLE_VERTICAL_MODULES;
  else process.env.LARES_ENABLE_VERTICAL_MODULES = value;
  return {
    [Symbol.dispose]() {
      if (previous === undefined) delete process.env.LARES_ENABLE_VERTICAL_MODULES;
      else process.env.LARES_ENABLE_VERTICAL_MODULES = previous;
    },
  };
}
