/** Количество машин к установке с учётом одинакового числа машин в каждом ряду. */
export function machinesToBuild(machines: number, lanes = 1): number {
  return lanes * Math.ceil(machines / lanes - 1e-9);
}
