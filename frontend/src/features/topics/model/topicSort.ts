export const SORT_LABELS = {
  default: 'Default',
  weakest: 'Weakest first',
  strongest: 'Strongest first',
  largest: 'Largest first',
  az: 'A → Z',
  za: 'Z → A',
}

export type SortMode = keyof typeof SORT_LABELS

export const SORT_OPTIONS = (Object.keys(SORT_LABELS) as SortMode[]).map(value => ({
  value,
  label: SORT_LABELS[value],
}))
