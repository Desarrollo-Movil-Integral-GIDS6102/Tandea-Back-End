import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EntregaService } from './entrega.service';
import type {
  EntregaRecord,
  EntregaRepositoryPort,
  NumeroParaEntrega,
} from '../../domain/ports/out/entrega-repository.port';

const ORGANIZADOR = { idUser: 10, role: 'usuario' };
const RECEPTOR = { idUser: 30, role: 'usuario' };

const numero = (extra: Partial<NumeroParaEntrega> = {}): NumeroParaEntrega => ({
  idNumber: 5,
  numberValue: 1,
  roundNumber: 1,
  idUser: 30,
  isDeadNumber: false,
  status: 'PENDIENTE',
  idTanda: 7,
  idAdmin: 10,
  tandaStatus: 'ACTIVA',
  contributionAmount: 100,
  numParticipants: 3,
  ...extra,
});

const entrega = { idPayout: 1, idTanda: 7, idUser: 30, idAdmin: 10 } as EntregaRecord;
const evidencia = { buffer: Buffer.from('x'), mimetype: 'image/jpeg', nombreOriginal: 'e.jpg' };

describe('EntregaService', () => {
  let repo: { [K in keyof EntregaRepositoryPort]: ReturnType<typeof vi.fn> };
  let storage: { subir: ReturnType<typeof vi.fn> };
  let eventos: { publicarEntregaRegistrada: ReturnType<typeof vi.fn> };
  let service: EntregaService;

  const registrar = (usuario = ORGANIZADOR, montos = { transferAmount: 300, cashAmount: 0 }) =>
    service.registrar({ idNumber: 5, ...montos, evidencia }, usuario);

  beforeEach(() => {
    repo = {
      buscarNumero: vi.fn().mockResolvedValue(numero()),
      listarNumerosDeLaVuelta: vi.fn().mockResolvedValue([]),
      contarCuotasPendientes: vi.fn().mockResolvedValue({ sinPago: 0, noConfirmadas: 0 }),
      buscarTurnoVigente: vi.fn().mockResolvedValue(5),
      registrar: vi.fn().mockResolvedValue(1),
      buscarPorId: vi.fn().mockResolvedValue(entrega),
      listarHistorialPorNumero: vi.fn().mockResolvedValue([entrega]),
      confirmarRecepcion: vi.fn().mockResolvedValue(true),
      rechazarEntrega: vi.fn().mockResolvedValue(true),
      crearDisputa: vi.fn(),
    };
    storage = { subir: vi.fn().mockResolvedValue('https://img/e.jpg') };
    eventos = { publicarEntregaRegistrada: vi.fn().mockResolvedValue(undefined) };
    service = new EntregaService(repo as unknown as EntregaRepositoryPort, storage, eventos);
  });

  it('el organizador registra la entrega del turno vigente con su evidencia', async () => {
    await registrar();

    expect(repo.registrar).toHaveBeenCalledWith({
      idNumber: 5,
      transferAmount: 300,
      cashAmount: 0,
      totalAmount: 300,
      evidenceUrl: 'https://img/e.jpg',
    });
    expect(eventos.publicarEntregaRegistrada).toHaveBeenCalledWith(
      expect.objectContaining({ idPayout: 1, idTanda: 7, idReceptor: 30 }),
    );
  });

  it('si el bus de eventos falla, la entrega igual queda registrada', async () => {
    eventos.publicarEntregaRegistrada.mockRejectedValue(new Error('bus caído'));
    await expect(registrar()).resolves.toMatchObject({ idPayout: 1 });
  });

  it('solo el organizador puede registrar', async () => {
    await expect(registrar(RECEPTOR)).rejects.toThrow('Solo el organizador');
    expect(storage.subir).not.toHaveBeenCalled();
  });

  it('rechaza un número que no es el turno vigente', async () => {
    repo.buscarTurnoVigente.mockResolvedValue(6);

    await expect(registrar()).rejects.toThrow('Aún no es el turno del número #1');
  });

  it('rechaza si el turno ya tiene entrega', async () => {
    repo.buscarNumero.mockResolvedValue(numero({ status: 'ENTREGA_PENDIENTE_CONFIRMACION' }));

    await expect(registrar()).rejects.toThrow('ya tiene una entrega');
  });

  it('rechaza montos que no suman la cuota por los números', async () => {
    await expect(registrar(ORGANIZADOR, { transferAmount: 100, cashAmount: 100 })).rejects.toThrow(
      'Los montos deben sumar 300.00',
    );
    expect(storage.subir).not.toHaveBeenCalled();
  });

  it('rechaza las tandas que no están en curso', async () => {
    repo.buscarNumero.mockResolvedValue(numero({ tandaStatus: 'PENDIENTE' }));
    await expect(registrar()).rejects.toThrow('no está en curso');
  });

  describe('monto a entregar con cuotas no confirmadas (AP-10)', () => {
    it('descuenta las cuotas no confirmadas y registra por el monto descontado', async () => {
      repo.contarCuotasPendientes.mockResolvedValue({ sinPago: 0, noConfirmadas: 1 });

      await registrar(ORGANIZADOR, { transferAmount: 200, cashAmount: 0 });

      expect(repo.registrar).toHaveBeenCalledWith(expect.objectContaining({ totalAmount: 200 }));
    });

    it('rechaza el total completo si hay cuotas sin confirmar y explica el descuento', async () => {
      repo.contarCuotasPendientes.mockResolvedValue({ sinPago: 0, noConfirmadas: 1 });

      await expect(registrar()).rejects.toThrow('deben sumar 200.00 (el total del turno menos 1 cuota no confirmada)');
      expect(storage.subir).not.toHaveBeenCalled();
    });

    it('con todas las cuotas sin confirmar no hay nada que entregar (409)', async () => {
      repo.contarCuotasPendientes.mockResolvedValue({ sinPago: 3, noConfirmadas: 3 });

      await expect(registrar()).rejects.toThrow('Aún no hay pagos confirmados');
    });

    it('un turno EN_RIESGO con pagos sin regularizar queda bloqueado', async () => {
      repo.buscarNumero.mockResolvedValue(numero({ status: 'EN_RIESGO' }));
      repo.contarCuotasPendientes.mockResolvedValue({ sinPago: 2, noConfirmadas: 2 });

      await expect(registrar()).rejects.toThrow('faltan 2 pagos por regularizar');
      expect(storage.subir).not.toHaveBeenCalled();
    });

    it('un turno EN_RIESGO ya regularizado (nadie sin pagar) deja registrar', async () => {
      repo.buscarNumero.mockResolvedValue(numero({ status: 'EN_RIESGO' }));
      repo.contarCuotasPendientes.mockResolvedValue({ sinPago: 0, noConfirmadas: 0 });

      await expect(registrar()).resolves.toMatchObject({ idPayout: 1 });
    });
  });

  describe('número muerto (AP-10)', () => {
    const muerto = () => numero({ idNumber: 9, numberValue: 0, isDeadNumber: true, idUser: null });
    const vuelta = (...estados: string[]) => [
      { roundNumber: 1, isDeadNumber: true, status: 'PENDIENTE' },
      ...estados.map((status) => ({ roundNumber: 1, isDeadNumber: false, status })),
    ];

    it('no se puede cobrar mientras queden turnos reales sin entregar', async () => {
      repo.buscarNumero.mockResolvedValue(muerto());
      repo.listarNumerosDeLaVuelta.mockResolvedValue(vuelta('ENTREGADO', 'PENDIENTE', 'EN_RIESGO'));

      await expect(registrar()).rejects.toThrow('solo puede cobrarse al terminar la vuelta 1');
      expect(repo.listarNumerosDeLaVuelta).toHaveBeenCalledWith(7, 1);
      expect(storage.subir).not.toHaveBeenCalled();
    });

    it('con la vuelta terminada ya no lo bloquea la regla del fin de vuelta', async () => {
      repo.buscarNumero.mockResolvedValue(muerto());
      repo.listarNumerosDeLaVuelta.mockResolvedValue(vuelta('ENTREGADO', 'ENTREGADO'));

      // Pasa el bloqueo; lo detiene la regla de siempre: no tiene participante a quien entregar
      await expect(registrar()).rejects.toThrow('participante');
    });
  });

  it('el dueño del número confirma la recepción; nadie más puede', async () => {
    await service.confirmar(1, RECEPTOR);
    expect(repo.confirmarRecepcion).toHaveBeenCalledWith(1);

    await expect(service.confirmar(1, ORGANIZADOR)).rejects.toThrow('quien recibe');
  });

  it('no se confirma dos veces', async () => {
    repo.confirmarRecepcion.mockResolvedValue(false);

    await expect(service.confirmar(1, RECEPTOR)).rejects.toThrow('ya fue confirmada');
  });

  it('el receptor reporta un problema como disputa', async () => {
    await service.reportarProblema(1, 'No llegó', RECEPTOR);

    expect(repo.crearDisputa).toHaveBeenCalledWith(7, 1, 30, 'No llegó');
  });

  it('un tercero no puede ver la entrega', async () => {
    await expect(service.obtener(1, { idUser: 99, role: 'usuario' })).rejects.toThrow('permisos');
  });

  describe('descuento de números propios y adeudos previos', () => {
    it('descuenta 2 números propios en tanda de 5x$1,000 -> exige $3,000', async () => {
      repo.buscarNumero.mockResolvedValue(numero({ contributionAmount: 1000, numParticipants: 5 }));
      repo.contarCuotasPendientes.mockResolvedValue({
        sinPago: 0,
        noConfirmadas: 0,
        numerosPropiosReceptor: 2,
        adeudosTurnosAnteriores: 0,
      });

      await expect(registrar(ORGANIZADOR, { transferAmount: 5000, cashAmount: 0 })).rejects.toThrow(
        'Los montos deben sumar 3000.00',
      );
      await registrar(ORGANIZADOR, { transferAmount: 3000, cashAmount: 0 });
      expect(repo.registrar).toHaveBeenCalledWith(expect.objectContaining({ totalAmount: 3000 }));
    });

    it('descuenta 1 número propio + 1 adeudo previo en tanda de 5x$1,000 -> exige $3,000', async () => {
      repo.buscarNumero.mockResolvedValue(numero({ contributionAmount: 1000, numParticipants: 5 }));
      repo.contarCuotasPendientes.mockResolvedValue({
        sinPago: 0,
        noConfirmadas: 0,
        numerosPropiosReceptor: 1,
        adeudosTurnosAnteriores: 1,
      });

      await registrar(ORGANIZADOR, { transferAmount: 3000, cashAmount: 0 });
      expect(repo.registrar).toHaveBeenCalledWith(expect.objectContaining({ totalAmount: 3000 }));
    });
  });

  describe('rechazar entrega e historial bidireccional', () => {
    it('el receptor puede rechazar una entrega pendiente con motivo', async () => {
      repo.buscarPorId.mockResolvedValue({ ...entrega, status: 'PENDIENTE' });
      await service.rechazar(1, 'Comprobante borroso', RECEPTOR);
      expect(repo.rechazarEntrega).toHaveBeenCalledWith(1, 'Comprobante borroso');
    });

    it('el organizador puede rechazar/anular su propia entrega pendiente para subir otro comprobante', async () => {
      repo.buscarPorId.mockResolvedValue({ ...entrega, status: 'PENDIENTE' });
      await service.rechazar(1, 'Subí foto equivocada', ORGANIZADOR);
      expect(repo.rechazarEntrega).toHaveBeenCalledWith(1, '[Organizador] Subí foto equivocada');
    });

    it('no permite rechazar una entrega ya confirmada ni por terceros', async () => {
      repo.buscarPorId.mockResolvedValue({ ...entrega, status: 'CONFIRMADO' });
      await expect(service.rechazar(1, 'Error', RECEPTOR)).rejects.toThrow('ya fue confirmada');

      repo.buscarPorId.mockResolvedValue({ ...entrega, status: 'PENDIENTE' });
      await expect(service.rechazar(1, 'Error', { idUser: 99, role: 'usuario' })).rejects.toThrow(
        'Solo quien recibe o el organizador',
      );
    });
  });

  describe('auto-confirmación cuando cobra el propio organizador', () => {
    it('permite cerrar el turno propio del organizador sin foto obligatoria y con autoConfirmar=true', async () => {
      repo.buscarNumero.mockResolvedValue(numero({ idUser: ORGANIZADOR.idUser, idAdmin: ORGANIZADOR.idUser }));

      await service.registrar(
        { idNumber: 5, transferAmount: 300, cashAmount: 0, evidencia: null },
        ORGANIZADOR,
      );

      expect(storage.subir).not.toHaveBeenCalled();
      expect(repo.registrar).toHaveBeenCalledWith({
        idNumber: 5,
        transferAmount: 300,
        cashAmount: 0,
        totalAmount: 300,
        evidenceUrl: null,
        autoConfirmar: true,
      });
      expect(eventos.publicarEntregaRegistrada).not.toHaveBeenCalled();
    });

    it('sigue exigiendo evidencia cuando el receptor es otro participante', async () => {
      await expect(
        service.registrar(
          { idNumber: 5, transferAmount: 300, cashAmount: 0, evidencia: null },
          ORGANIZADOR,
        ),
      ).rejects.toThrow('Adjunta la foto de evidencia');
    });
  });
});
