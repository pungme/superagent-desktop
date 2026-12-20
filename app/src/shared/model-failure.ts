/** Model/catalog failures require a provider-default repair, not another call with the rejected model. */
export function isModelFailure(reason: unknown): boolean {
  return (
    typeof reason === 'string' &&
    /model_not_found|model_not_supported|model_not_in_accessible_catalog|invalid[_ ]model|unsupported[_ ]model|model[^\n]{0,160}(?:not supported|not available|not found|does not exist|not accessible)|could not select an available .+ model/i.test(
      reason
    )
  )
}
