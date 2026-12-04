export const getNextUntitledProjectName = (projects: { name: string }[]) => {
  const names = new Set(projects.map((project) => project.name))

  if (!names.has('Untitled')) return 'Untitled'

  let index = 2

  while (names.has(`Untitled ${index}`)) index += 1

  return `Untitled ${index}`
}
