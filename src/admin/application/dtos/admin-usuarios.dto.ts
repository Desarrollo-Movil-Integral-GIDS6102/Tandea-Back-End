import { z } from 'zod';

const zBooleanoOpcional = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (typeof val === 'boolean') return val;
    return val === 'true';
  });

export const zBuscarUsuariosQuery = z
  .object({
    q: z.string().trim().max(150, 'La búsqueda no puede exceder 150 caracteres').optional(),
    search: z.string().trim().max(150, 'La búsqueda no puede exceder 150 caracteres').optional(),
    active: zBooleanoOpcional,
  })
  .transform(({ q, search, active }) => {
    const termino = (q ?? search)?.trim();
    return {
      q: termino && termino.length > 0 ? termino : undefined,
      active,
    };
  });

export const zSuspenderUsuarioDto = z
  .object({
    motivo: z.string().trim().max(500, 'El motivo no puede exceder 500 caracteres').optional(),
    reason: z.string().trim().max(500, 'El motivo no puede exceder 500 caracteres').optional(),
  })
  .transform(({ motivo, reason }) => {
    const texto = (motivo ?? reason)?.trim();
    return {
      motivo: texto && texto.length > 0 ? texto : undefined,
    };
  });

export const zCrearAdminDto = z.object({
  name: z
    .string({ required_error: 'El nombre es requerido' })
    .trim()
    .min(1, 'El nombre es requerido')
    .max(100, 'El nombre no puede exceder 100 caracteres'),
  lastName: z
    .string({ required_error: 'El apellido es requerido' })
    .trim()
    .min(1, 'El apellido es requerido')
    .max(100, 'El apellido no puede exceder 100 caracteres'),
  email: z
    .string({ required_error: 'El correo electrónico es requerido' })
    .trim()
    .toLowerCase()
    .email('El formato del correo electrónico no es válido')
    .max(255, 'El correo no puede exceder 255 caracteres'),
});

export const zCambiarEstadoAdminDto = z.object({
  active: z.boolean({ required_error: 'El campo active es requerido' }),
});
