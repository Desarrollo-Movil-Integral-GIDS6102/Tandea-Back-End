import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  AUTH_USER_REPOSITORY_PORT,
  type AuthUserRepositoryPort,
} from '../../../../domain/ports/out/auth-user-repository.port';

@Injectable()
export class RetencionUsuariosCron {
  private readonly logger = new Logger(RetencionUsuariosCron.name);

  constructor(
    @Inject(AUTH_USER_REPOSITORY_PORT)
    private readonly userRepository: AuthUserRepositoryPort,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async anonimizarCuentasConRetencionVencida(): Promise<void> {
    try {
      const procesados = (await this.userRepository.anonimizarUsuariosVencidos?.(30)) ?? 0;
      if (procesados > 0) {
        this.logger.log(`Se anonimizaron ${procesados} cuentas con más de 30 días de borrado lógico.`);
      }
    } catch (error: unknown) {
      this.logger.error(
        `Error al ejecutar la anonimización de retención de 30 días: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
