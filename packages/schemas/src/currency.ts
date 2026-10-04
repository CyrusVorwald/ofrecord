/**
 * The currencies whose minor unit is not two, from ISO 4217 List One as SIX published it on
 * 2026-09-17. Every other code takes two: the codes the list gives no minor unit (N.A., such as XAU
 * and XDR) and any code the list does not hold, since a currency field admits any three capital
 * letters.
 */
export const minorUnitExceptions: Readonly<Record<string, number>> = {
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  UYI: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
  CLF: 4,
  UYW: 4,
};

/** The decimal places an amount in the currency may have and is shown with. */
export const minorUnits = (code: string): number => minorUnitExceptions[code] ?? 2;
