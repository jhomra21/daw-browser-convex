export type ControlPlanError = {
  code: 'validation' | 'not-found' | 'limit-exceeded'
  message: string
  actionIndex: number
}

export const planError = (actionIndex: number, code: ControlPlanError['code'], message: string): never => {
  throw { code, message, actionIndex } satisfies ControlPlanError
}
