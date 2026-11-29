import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DATABASE_TOKEN } from '../../../../../common/tokens';
import {
  disputeTable,
  evidenceTable,
  numberTable,
  payoutTable,
  tandaTable,
} from '../../../../../database/tandea.schema';
import {
  CuotasPendientes,
  EntregaRecord,
  EntregaRepositoryPort,
  NumeroDeLaVueltaRecord,
  NumeroParaEntrega,
  RegistrarEntregaData,
} from '../../../../domain/ports/out/entrega-repository.port';

@Injectable()
export class DrizzleEntregaRepository implements EntregaRepositoryPort {
  constructor(
    @Inject(DATABASE_TOKEN)
    private readonly db: NodePgDatabase,
  ) {}

  async buscarNumero(idNumber: number): Promise<NumeroParaEntrega | null> {
    const [row] = await this.db
      .select({
        idNumber: numberTable.idNumber,
        numberValue: numberTable.numberValue,
        roundNumber: numberTable.roundNumber,
        idUser: numberTable.idUser,
        isDeadNumber: numberTable.isDeadNumber,
        status: numberTable.status,
        idTanda: tandaTable.idTanda,
        idAdmin: tandaTable.idAdmin,
        tandaStatus: tandaTable.status,
        contributionAmount: tandaTable.contributionAmount,
        numParticipants: tandaTable.numParticipants,
      })
      .from(numberTable)
      .innerJoin(tandaTable, eq(tandaTable.idTanda, numberTable.idTanda))
      .where(and(eq(numberTable.idNumber, idNumber), isNull(numberTable.deletedAt)))
      .limit(1);

    return row ? { ...row, contributionAmount: Number(row.contributionAmount) } : null;
  }

  async contarCuotasPendientes(idTanda: number, idNumberTurno?: number): Promise<CuotasPendientes> {
    // 1. Identificar el turno vigente (o el número indicado) para conocer quién cobra y qué número de turno es
    const [turnoRow] = await this.db
      .select({
        idNumber: numberTable.idNumber,
        numberValue: numberTable.numberValue,
        idUser: numberTable.idUser,
      })
      .from(numberTable)
      .where(
        idNumberTurno !== undefined
          ? and(eq(numberTable.idNumber, idNumberTurno), isNull(numberTable.deletedAt))
          : this.turnoAbierto(idTanda),
      )
      .orderBy(asc(numberTable.numberValue))
      .limit(1);

    const turnNumber = turnoRow?.numberValue ?? 1;
    const idUserReceptor = turnoRow?.idUser ?? null;

    // 2. Contar cuántos números en esta tanda pertenecen a quien cobra este turno (exentos hoy)
    let numerosPropiosReceptor = 0;
    let adeudosTurnosAnteriores = 0;

    if (idUserReceptor !== null) {
      const [propiosRow] = await this.db
        .select({ total: count() })
        .from(numberTable)
        .where(
          and(
            eq(numberTable.idTanda, idTanda),
            eq(numberTable.isDeadNumber, false),
            eq(numberTable.idUser, idUserReceptor),
            isNull(numberTable.deletedAt),
          ),
        );
      numerosPropiosReceptor = Number(propiosRow?.total ?? 0);

      // 3. Contar adeudos de quien cobra en turnos anteriores ya entregados donde NO le tocó cobrar a él
      const adeudosRes = await this.db.execute(sql`
        SELECT count(*)::int AS faltantes
        FROM "number" prev_turn
        CROSS JOIN "number" my_num
        WHERE prev_turn.id_tanda = ${idTanda}
          AND prev_turn.is_dead_number = false
          AND prev_turn.deleted_at IS NULL
          AND prev_turn.status = 'ENTREGADO'
          AND prev_turn.number_value < ${turnNumber}
          AND (prev_turn.id_user IS NULL OR prev_turn.id_user <> ${idUserReceptor})
          AND my_num.id_tanda = ${idTanda}
          AND my_num.is_dead_number = false
          AND my_num.deleted_at IS NULL
          AND my_num.id_user = ${idUserReceptor}
          AND NOT EXISTS (
            SELECT 1 FROM "payment" p
            WHERE p.id_number = my_num.id_number
              AND p.turn_number = prev_turn.number_value
              AND p.status = 'CONFIRMADO'
              AND p.id_dead_number IS NULL
          )
      `);
      const primeraFila = (adeudosRes.rows?.[0] as { faltantes?: number } | undefined);
      adeudosTurnosAnteriores = Number(primeraFila?.faltantes ?? 0);
    }

    // 4. Contar cuotas pendientes / no confirmadas solo de los OTROS participantes en este turno
    const condicionesOtros = [
      eq(numberTable.idTanda, idTanda),
      eq(numberTable.isDeadNumber, false),
      isNotNull(numberTable.idUser),
      isNull(numberTable.deletedAt),
      ...(idUserReceptor !== null ? [ne(numberTable.idUser, idUserReceptor)] : []),
    ];

    const [fila] = await this.db
      .select({
        sinPago: sql<number>`count(*) filter (where not exists (
          select 1 from "payment" as p
          where p."id_number" = "number"."id_number"
            and p."turn_number" = ${turnNumber}
            and p."status" in ('PENDIENTE', 'CONFIRMADO')
        ))`.mapWith(Number),
        noConfirmadas: sql<number>`count(*) filter (where not exists (
          select 1 from "payment" as p
          where p."id_number" = "number"."id_number"
            and p."turn_number" = ${turnNumber}
            and p."status" = 'CONFIRMADO'
        ))`.mapWith(Number),
      })
      .from(numberTable)
      .where(and(...condicionesOtros));

    return {
      sinPago: fila?.sinPago ?? 0,
      noConfirmadas: fila?.noConfirmadas ?? 0,
      numerosPropiosReceptor,
      adeudosTurnosAnteriores,
    };
  }

  async listarNumerosDeLaVuelta(idTanda: number, roundNumber: number): Promise<NumeroDeLaVueltaRecord[]> {
    return this.db
      .select({
        roundNumber: numberTable.roundNumber,
        isDeadNumber: numberTable.isDeadNumber,
        status: numberTable.status,
      })
      .from(numberTable)
      .where(
        and(
          eq(numberTable.idTanda, idTanda),
          eq(numberTable.roundNumber, roundNumber),
          isNull(numberTable.deletedAt),
        ),
      );
  }

  async buscarTurnoVigente(idTanda: number): Promise<number | null> {
    const [row] = await this.db
      .select({ idNumber: numberTable.idNumber })
      .from(numberTable)
      .where(this.turnoAbierto(idTanda))
      .orderBy(asc(numberTable.numberValue))
      .limit(1);

    return row?.idNumber ?? null;
  }

  async registrar(data: RegistrarEntregaData): Promise<number | null> {
    return this.db.transaction(async (tx) => {
      const nuevoEstadoNumero = data.autoConfirmar
        ? 'ENTREGADO'
        : 'ENTREGA_PENDIENTE_CONFIRMACION';
      const actualizados = await tx
        .update(numberTable)
        .set({ status: nuevoEstadoNumero, updatedAt: new Date() })
        .where(
          and(
            eq(numberTable.idNumber, data.idNumber),
            ne(numberTable.status, 'ENTREGA_PENDIENTE_CONFIRMACION'),
            ne(numberTable.status, 'ENTREGADO'),
          ),
        )
        .returning({ idNumber: numberTable.idNumber, idTanda: numberTable.idTanda });
      if (actualizados.length === 0) {
        return null;
      }

      const [payout] = await tx
        .insert(payoutTable)
        .values({
          idNumber: data.idNumber,
          transferAmount: data.transferAmount.toFixed(2),
          cashAmount: data.cashAmount.toFixed(2),
          totalAmount: data.totalAmount.toFixed(2),
          confirmedByAdmin: true,
          confirmedByRecipient: Boolean(data.autoConfirmar),
          status: data.autoConfirmar ? 'CONFIRMADO' : 'PENDIENTE',
        })
        .returning({ idPayout: payoutTable.idPayout });

      if (data.evidenceUrl) {
        await tx
          .insert(evidenceTable)
          .values({ idPayout: payout.idPayout, fileUrl: data.evidenceUrl });
      }

      if (data.autoConfirmar) {
        const idTanda = actualizados[0].idTanda;
        const [abierto] = await tx
          .select({ idNumber: numberTable.idNumber })
          .from(numberTable)
          .where(this.turnoAbierto(idTanda))
          .limit(1);
        if (!abierto) {
          await tx
            .update(tandaTable)
            .set({ status: 'FINALIZADA', updatedAt: new Date() })
            .where(eq(tandaTable.idTanda, idTanda));
        }
      }

      return payout.idPayout;
    });
  }

  async buscarPorId(idPayout: number): Promise<EntregaRecord | null> {
    const [row] = await this.db
      .select({
        idPayout: payoutTable.idPayout,
        idNumber: payoutTable.idNumber,
        numberValue: numberTable.numberValue,
        idTanda: tandaTable.idTanda,
        nombreTanda: tandaTable.name,
        idUser: numberTable.idUser,
        idAdmin: tandaTable.idAdmin,
        transferAmount: payoutTable.transferAmount,
        cashAmount: payoutTable.cashAmount,
        totalAmount: payoutTable.totalAmount,
        confirmedByAdmin: payoutTable.confirmedByAdmin,
        confirmedByRecipient: payoutTable.confirmedByRecipient,
        rejectionReason: payoutTable.rejectionReason,
        status: payoutTable.status,
        evidenceUrl: evidenceTable.fileUrl,
        createdAt: payoutTable.createdAt,
      })
      .from(payoutTable)
      .innerJoin(numberTable, eq(numberTable.idNumber, payoutTable.idNumber))
      .innerJoin(tandaTable, eq(tandaTable.idTanda, numberTable.idTanda))
      .leftJoin(evidenceTable, eq(evidenceTable.idPayout, payoutTable.idPayout))
      .where(eq(payoutTable.idPayout, idPayout))
      .limit(1);

    if (!row) {
      return null;
    }
    return {
      ...row,
      transferAmount: Number(row.transferAmount),
      cashAmount: Number(row.cashAmount),
      totalAmount: Number(row.totalAmount),
    };
  }

  async listarHistorialPorNumero(idNumber: number): Promise<EntregaRecord[]> {
    const rows = await this.db
      .select({
        idPayout: payoutTable.idPayout,
        idNumber: payoutTable.idNumber,
        numberValue: numberTable.numberValue,
        idTanda: tandaTable.idTanda,
        nombreTanda: tandaTable.name,
        idUser: numberTable.idUser,
        idAdmin: tandaTable.idAdmin,
        transferAmount: payoutTable.transferAmount,
        cashAmount: payoutTable.cashAmount,
        totalAmount: payoutTable.totalAmount,
        confirmedByAdmin: payoutTable.confirmedByAdmin,
        confirmedByRecipient: payoutTable.confirmedByRecipient,
        rejectionReason: payoutTable.rejectionReason,
        status: payoutTable.status,
        evidenceUrl: evidenceTable.fileUrl,
        createdAt: payoutTable.createdAt,
      })
      .from(payoutTable)
      .innerJoin(numberTable, eq(numberTable.idNumber, payoutTable.idNumber))
      .innerJoin(tandaTable, eq(tandaTable.idTanda, numberTable.idTanda))
      .leftJoin(evidenceTable, eq(evidenceTable.idPayout, payoutTable.idPayout))
      .where(eq(payoutTable.idNumber, idNumber))
      .orderBy(desc(payoutTable.createdAt), desc(payoutTable.idPayout));

    return rows.map((row) => ({
      ...row,
      transferAmount: Number(row.transferAmount),
      cashAmount: Number(row.cashAmount),
      totalAmount: Number(row.totalAmount),
    }));
  }

  async confirmarRecepcion(idPayout: number): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [payout] = await tx
        .update(payoutTable)
        .set({ confirmedByRecipient: true, status: 'CONFIRMADO', updatedAt: new Date() })
        .where(and(eq(payoutTable.idPayout, idPayout), eq(payoutTable.status, 'PENDIENTE')))
        .returning({ idNumber: payoutTable.idNumber });
      if (!payout) {
        return false;
      }

      const [numero] = await tx
        .update(numberTable)
        .set({ status: 'ENTREGADO', updatedAt: new Date() })
        .where(eq(numberTable.idNumber, payout.idNumber))
        .returning({ idTanda: numberTable.idTanda });

      const [abiertos] = await tx
        .select({ total: count() })
        .from(numberTable)
        .where(this.turnoAbierto(numero.idTanda));

      if (Number(abiertos?.total ?? 0) === 0) {
        await tx
          .update(tandaTable)
          .set({ status: 'FINALIZADA', updatedAt: new Date() })
          .where(eq(tandaTable.idTanda, numero.idTanda));
      }
      return true;
    });
  }

  async rechazarEntrega(idPayout: number, motivo: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [payout] = await tx
        .update(payoutTable)
        .set({
          status: 'RECHAZADO',
          rejectionReason: motivo.trim(),
          updatedAt: new Date(),
        })
        .where(and(eq(payoutTable.idPayout, idPayout), eq(payoutTable.status, 'PENDIENTE')))
        .returning({ idNumber: payoutTable.idNumber });
      if (!payout) {
        return false;
      }

      await tx
        .update(numberTable)
        .set({ status: 'PENDIENTE', updatedAt: new Date() })
        .where(eq(numberTable.idNumber, payout.idNumber));

      return true;
    });
  }

  async crearDisputa(
    idTanda: number,
    idPayout: number,
    idReporter: number,
    motivo: string,
  ): Promise<void> {
    await this.db.insert(disputeTable).values({ idTanda, idPayout, idReporter, reason: motivo });
  }

  /** Números de participantes (#1..#N) cuyo turno sigue sin cerrarse. */
  private turnoAbierto(idTanda: number) {
    return and(
      eq(numberTable.idTanda, idTanda),
      eq(numberTable.isDeadNumber, false),
      gte(numberTable.numberValue, 1),
      ne(numberTable.status, 'ENTREGADO'),
      isNull(numberTable.deletedAt),
    );
  }
}
