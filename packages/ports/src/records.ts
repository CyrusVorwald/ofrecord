/** A model and its version, as every model port's description and record name them. */
export interface ModelName {
  name: string;
  version: string;
}

/** Whether `model` names a model and its version, each as text of 1 to 200 characters. */
export const modelNamed = (model: ModelName | undefined): boolean =>
  [model?.name, model?.version].every(
    (s) => typeof s === "string" && s.length > 0 && s.length <= 200,
  );

/** Whether `n` is a whole number of zero or more: a count of units, characters, or tokens. */
export const count = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;

/** Whether `name` names an adapter or a provider: lowercase letters, digits and hyphens, a letter first. */
export const adapterNamed = (name: unknown): boolean =>
  typeof name === "string" && /^[a-z][a-z0-9-]*$/.test(name);
