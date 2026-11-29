import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import { AuthUserEntity } from '../../domain/entities/auth-user.entity';
import type { AuthUserRepositoryPort } from '../../domain/ports/out/auth-user-repository.port';
import type { MailPort } from '../../../common/ports/out/mail.port';

describe('AuthService — Eliminación lógica de cuenta y retención 30 días', () => {
  let repo: { [K in keyof AuthUserRepositoryPort]: ReturnType<typeof vi.fn> };
  let mail: MailPort;
  let jwt: JwtService;
  let service: AuthService;
  let passwordHash: string;

  const crearEntidad = (extra: { active?: boolean; deletedAt?: Date | null } = {}) =>
    new AuthUserEntity(
      12,
      'ana@tandea.mx',
      passwordHash,
      'Ana',
      'Gómez',
      2,
      'usuario',
      extra.active ?? true,
      null,
      null,
      extra.deletedAt ?? null,
    );

  beforeEach(async () => {
    passwordHash = await bcrypt.hash('Segura123!', 4);
    repo = {
      findByEmail: vi.fn(),
      findById: vi.fn().mockResolvedValue(crearEntidad()),
      existsByEmail: vi.fn(),
      findRoleIdByName: vi.fn(),
      save: vi.fn(),
      updateProfile: vi.fn(),
      updatePassword: vi.fn(),
      obtenerTandasPendientes: vi.fn().mockResolvedValue([]),
      deleteAccount: vi.fn().mockResolvedValue(undefined),
      anonimizarCuentasExpiradas: vi.fn().mockResolvedValue(0),
      findActivePasswordResetCode: vi.fn(),
      createPasswordResetCode: vi.fn(),
      incrementPasswordResetAttempts: vi.fn(),
      markPasswordResetCodeUsed: vi.fn(),
    };
    mail = { sendMail: vi.fn().mockResolvedValue(true) };
    jwt = { sign: vi.fn().mockReturnValue('jwt-token') } as unknown as JwtService;
    service = new AuthService(repo as unknown as AuthUserRepositoryPort, mail, jwt);
  });

  it('verificarEliminacionCuenta bloquea si tiene tandas sin concluir (organizador o participante)', async () => {
    repo.obtenerTandasPendientes.mockResolvedValue([
      { idTanda: 3, name: 'Tanda Oficina', status: 'ACTIVA', rol: 'organizador' },
      { idTanda: 5, name: 'Tanda Familia', status: 'PENDIENTE', rol: 'participante' },
    ]);

    const res = await service.verificarEliminacionCuenta(12);

    expect(res.puedeEliminar).toBe(false);
    expect(res.diasRetencion).toBe(30);
    expect(res.tandasPendientes).toHaveLength(2);
  });

  it('eliminarCuenta lanza 409 Conflict si el usuario participa u organiza una tanda no concluida', async () => {
    repo.obtenerTandasPendientes.mockResolvedValue([
      { idTanda: 3, name: 'Tanda Oficina', status: 'ACTIVA', rol: 'organizador' },
    ]);

    await expect(service.eliminarCuenta(12, 'Segura123!')).rejects.toThrow(ConflictException);
    expect(repo.deleteAccount).not.toHaveBeenCalled();
  });

  it('eliminarCuenta ejecuta borrado lógico cuando todas las tandas concluyeron', async () => {
    repo.obtenerTandasPendientes.mockResolvedValue([]);

    await service.eliminarCuenta(12, 'Segura123!');

    expect(repo.deleteAccount).toHaveBeenCalledWith(12);
  });

  it('validateUser rechaza iniciar sesión en una cuenta eliminada en periodo de retención de 30 días', async () => {
    repo.findByEmail.mockResolvedValue(
      crearEntidad({ active: false, deletedAt: new Date('2026-11-20T00:00:00Z') }),
    );

    await expect(service.validateUser('ana@tandea.mx', 'Segura123!')).rejects.toThrow(
      ForbiddenException,
    );
  });
});
