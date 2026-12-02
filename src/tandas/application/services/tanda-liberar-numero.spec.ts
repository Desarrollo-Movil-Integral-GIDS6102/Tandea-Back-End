import 'reflect-metadata';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { Tanda } from '../../domain/entities/tanda.entity';
import type { NumberRepositoryPort } from '../../domain/ports/out/number-repository.port';
import type { TandaRepositoryPort } from '../../domain/ports/out/tanda-repository.port';
import { TandaService } from './tanda.service';

function tandaDePrueba(status: 'PENDIENTE' | 'ACTIVA'): Tanda {
  return new Tanda({
    idTanda: 10,
    name: 'Tanda Oficina',
    description: null,
    startDate: '2026-12-10',
    endDate: '2027-02-10',
    contributionAmount: '1000.00',
    numParticipants: 5,
    numRounds: 1,
    graceDays: 2,
    periodicity: 'quincenal',
    hasDeadNumber: false,
    idTandaType: 1,
    idAdmin: 1,
    status,
    inviteCode: 'TND-123456',
    active: true,
  });
}

describe('TandaService.liberarNumero', () => {
  it('permite a un participante liberar un número individual mientras la tanda está PENDIENTE', async () => {
    const tandaRepo = {
      findById: vi.fn().mockResolvedValue(tandaDePrueba('PENDIENTE')),
    } as unknown as TandaRepositoryPort;
    const numberRepo = {
      liberarNumeroIndividual: vi.fn().mockResolvedValue(true),
      findByUserInTanda: vi.fn().mockResolvedValue([
        {
          idNumber: 201,
          idTanda: 10,
          roundNumber: 1,
          numberValue: 2,
          idUser: 7,
          isDeadNumber: false,
          status: 'PENDIENTE',
        },
      ]),
    } as unknown as NumberRepositoryPort;

    const service = new TandaService(tandaRepo, numberRepo);
    const res = await service.liberarNumero(10, 202, 7);

    expect(numberRepo.liberarNumeroIndividual).toHaveBeenCalledWith(10, 202, 7);
    expect(res).toEqual({ liberado: true, numerosRestantes: 1 });
  });

  it('rechaza liberar un número cuando la tanda ya inició (ACTIVA)', async () => {
    const tandaRepo = {
      findById: vi.fn().mockResolvedValue(tandaDePrueba('ACTIVA')),
    } as unknown as TandaRepositoryPort;
    const numberRepo = {
      liberarNumeroIndividual: vi.fn(),
    } as unknown as NumberRepositoryPort;

    const service = new TandaService(tandaRepo, numberRepo);
    await expect(service.liberarNumero(10, 202, 7)).rejects.toThrow(ConflictException);
    expect(numberRepo.liberarNumeroIndividual).not.toHaveBeenCalled();
  });

  it('lanza NotFoundException si el número no pertenece al usuario o no existe', async () => {
    const tandaRepo = {
      findById: vi.fn().mockResolvedValue(tandaDePrueba('PENDIENTE')),
    } as unknown as TandaRepositoryPort;
    const numberRepo = {
      liberarNumeroIndividual: vi.fn().mockResolvedValue(false),
    } as unknown as NumberRepositoryPort;

    const service = new TandaService(tandaRepo, numberRepo);
    await expect(service.liberarNumero(10, 999, 7)).rejects.toThrow(NotFoundException);
  });
});
