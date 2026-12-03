export type ZoneType = 'LOCAL' | 'REGIONAL' | 'METRO' | 'REMOTE';
export type PaymentMode = 'PREPAID' | 'COD';

export interface PincodeZoneRow {
  pincode: string;
  city: string;
  state: string;
  zone: ZoneType;
  serviceable: number;
  cod_allowed: number;
  sla_days: number;
}

export interface RateCalculationInput {
  originPincode: string;
  destPincode: string;
  actualWeightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  paymentMode: PaymentMode;
  codAmount: number;
}

export interface RateBreakdown {
  originPincode: string;
  destPincode: string;
  originCity: string;
  destCity: string;
  zone: ZoneType;
  slaDays: number;
  actualWeightKg: number;
  volumetricWeightKg: number;
  chargeableWeightKg: number;
  slabs: number;
  ratePerSlab: number;
  baseFreight: number;
  fuelSurcharge: number;
  codFee: number;
  gstAmount: number;
  totalCharge: number;
  paymentMode: PaymentMode;
  codAmount: number;
}

const ZONE_SLAB_RATES: Record<ZoneType, number> = {
  LOCAL: 40,
  REGIONAL: 65,
  METRO: 85,
  REMOTE: 120,
};

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function ceilToHalfKg(weightKg: number): number {
  const slabs = Math.max(1, Math.ceil((weightKg - 1e-9) / 0.5));
  return round2(slabs * 0.5);
}

export class RateValidationError extends Error {
  public readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'RateValidationError';
    this.statusCode = statusCode;
  }
}

export function computeRateBreakdown(
  input: RateCalculationInput,
  originZone: PincodeZoneRow | undefined,
  destZone: PincodeZoneRow | undefined
): RateBreakdown {
  if (!originZone) {
    throw new RateValidationError(`Origin pincode ${input.originPincode} not found`);
  }
  if (originZone.serviceable !== 1) {
    throw new RateValidationError(`Origin pincode ${input.originPincode} is not serviceable`);
  }
  if (!destZone) {
    throw new RateValidationError(`Destination pincode ${input.destPincode} not found`);
  }
  if (destZone.serviceable !== 1) {
    throw new RateValidationError(`Destination pincode ${input.destPincode} is not serviceable`);
  }

  if (
    !Number.isFinite(input.actualWeightKg) ||
    !Number.isFinite(input.lengthCm) ||
    !Number.isFinite(input.widthCm) ||
    !Number.isFinite(input.heightCm) ||
    input.actualWeightKg <= 0 ||
    input.lengthCm <= 0 ||
    input.widthCm <= 0 ||
    input.heightCm <= 0
  ) {
    throw new RateValidationError('Weight and dimensions (L, W, H) must be greater than 0');
  }

  if (input.paymentMode !== 'PREPAID' && input.paymentMode !== 'COD') {
    throw new RateValidationError('Payment mode must be PREPAID or COD');
  }

  if (input.paymentMode === 'COD') {
    if (destZone.cod_allowed !== 1) {
      throw new RateValidationError(
        `COD is not allowed for destination pincode ${input.destPincode} (${destZone.city})`
      );
    }
    if (!Number.isFinite(input.codAmount) || input.codAmount <= 0) {
      throw new RateValidationError('COD amount must be greater than 0 for COD shipments');
    }
  } else if (!Number.isFinite(input.codAmount) || input.codAmount < 0) {
    throw new RateValidationError('Invalid COD amount');
  }

  const rawVolumetric = (input.lengthCm * input.widthCm * input.heightCm) / 5000;
  const volumetricWeightKg = ceilToHalfKg(rawVolumetric);
  const chargeableWeightKg = ceilToHalfKg(Math.max(input.actualWeightKg, volumetricWeightKg));
  const slabs = Math.max(1, Math.round(chargeableWeightKg / 0.5));

  // Zone is determined by destination zone when shipping from hub, or LOCAL if same pincode
  const effectiveZone: ZoneType =
    input.originPincode === input.destPincode ? 'LOCAL' : destZone.zone;
  const ratePerSlab = ZONE_SLAB_RATES[effectiveZone];

  const baseFreight = round2(slabs * ratePerSlab);
  const fuelSurcharge = round2(baseFreight * 0.08);
  const codFee =
    input.paymentMode === 'COD' ? round2(Math.max(40, input.codAmount * 0.02)) : 0;
  const taxableAmount = round2(baseFreight + fuelSurcharge + codFee);
  const gstAmount = round2(taxableAmount * 0.18);
  const totalCharge = round2(taxableAmount + gstAmount);

  return {
    originPincode: input.originPincode,
    destPincode: input.destPincode,
    originCity: originZone.city,
    destCity: destZone.city,
    zone: effectiveZone,
    slaDays: effectiveZone === 'LOCAL' ? 1 : destZone.sla_days,
    actualWeightKg: round2(input.actualWeightKg),
    volumetricWeightKg,
    chargeableWeightKg,
    slabs,
    ratePerSlab,
    baseFreight,
    fuelSurcharge,
    codFee,
    gstAmount,
    totalCharge,
    paymentMode: input.paymentMode,
    codAmount: input.paymentMode === 'COD' ? round2(input.codAmount) : 0,
  };
}
