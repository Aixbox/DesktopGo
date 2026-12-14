interface StackedIconIdentity {
  id: string
}

export const getStackedIconMotionKey = (stackedIcons: readonly StackedIconIdentity[]) =>
  JSON.stringify(stackedIcons.map(({ id }) => id))

export const getStackedIconScale = (index: number) => Math.max(0.82, 0.96 - index * 0.04)
