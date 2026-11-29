export interface DatosMontoAEntregar {
  /** Cuota que paga cada número, en pesos. */
  montoCuota: number;
  numParticipantes: number;
  /** Cuotas de otros participantes en el turno actual que no están CONFIRMADAS. */
  cuotasNoConfirmadas: number;
  /** Cantidad de números en la tanda que pertenecen a quien cobra este turno (se descuentan automáticamente). */
  numerosPropiosReceptor?: number;
  /** Cantidad de cuotas que quien cobra dejó sin pagar en turnos anteriores ya cerrados. */
  adeudosTurnosAnteriores?: number;
}

export interface MontoAEntregar {
  /** Lo que se juntaría si todos los números pagaran: cuota × participantes. */
  totalTurno: number;
  /** Lo que se descuenta en total (números propios + adeudos previos + cuotas no confirmadas de otros). */
  descuento: number;
  /** Lo que realmente se le entrega a quien cobra el turno (nunca negativo). */
  montoAEntregar: number;
  cuotasNoConfirmadas: number;
  numerosPropiosReceptor?: number;
  descuentoNumerosPropios?: number;
  adeudosTurnosAnteriores?: number;
  descuentoAdeudosAnteriores?: number;
  descuentoCuotasNoConfirmadas?: number;
}

/**
 * Función pura de dominio (AP-10): monto que recibe quien cobra el turno =
 * total del turno − (números propios de quien cobra + adeudos previos de quien cobra + cuotas no confirmadas de otros).
 *
 * Trabaja en centavos para no arrastrar errores de punto flotante.
 */
export function calcularMontoAEntregar(datos: DatosMontoAEntregar): MontoAEntregar {
  const cuotaCentavos = Math.round(datos.montoCuota * 100);
  const propios = Math.min(Math.max(datos.numerosPropiosReceptor ?? 0, 0), datos.numParticipantes);
  const maxOtros = Math.max(datos.numParticipantes - propios, 0);
  const noConfirmadas = Math.min(Math.max(datos.cuotasNoConfirmadas, 0), maxOtros);
  const adeudosPrevios = Math.max(datos.adeudosTurnosAnteriores ?? 0, 0);

  const totalCentavos = cuotaCentavos * datos.numParticipantes;
  const descuentoPropiosCentavos = cuotaCentavos * propios;
  const descuentoAdeudosCentavos = cuotaCentavos * adeudosPrevios;
  const descuentoOtrosCentavos = cuotaCentavos * noConfirmadas;
  const descuentoTotalCentavos = Math.min(
    totalCentavos,
    descuentoPropiosCentavos + descuentoAdeudosCentavos + descuentoOtrosCentavos,
  );

  const base: MontoAEntregar = {
    totalTurno: totalCentavos / 100,
    descuento: descuentoTotalCentavos / 100,
    montoAEntregar: Math.max(totalCentavos - descuentoTotalCentavos, 0) / 100,
    cuotasNoConfirmadas: noConfirmadas,
  };

  if (datos.numerosPropiosReceptor !== undefined || datos.adeudosTurnosAnteriores !== undefined) {
    return {
      ...base,
      numerosPropiosReceptor: propios,
      descuentoNumerosPropios: descuentoPropiosCentavos / 100,
      adeudosTurnosAnteriores: adeudosPrevios,
      descuentoAdeudosAnteriores: descuentoAdeudosCentavos / 100,
      descuentoCuotasNoConfirmadas: descuentoOtrosCentavos / 100,
    };
  }

  return base;
}
