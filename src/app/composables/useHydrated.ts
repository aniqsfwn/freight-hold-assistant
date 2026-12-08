/** False until the page's script has taken over, so a click before then cannot send a form the plain HTML way. */
export function useHydrated() {
  const hydrated = ref(false)
  onMounted(() => {
    hydrated.value = true
  })
  return hydrated
}
