-- v2.3 -> v2.4: confirmación de pagos con revisión manual y bloque desde el que se busca el pago de cada orden.
-- Solo para bases de datos creadas con un schema.sql anterior; una base nueva ya lo incluye.
BEGIN;

ALTER TABLE ordenes DROP CONSTRAINT IF EXISTS ordenes_estado_check;
ALTER TABLE ordenes ADD CONSTRAINT ordenes_estado_check
  CHECK (estado IN ('creada', 'pagada', 'cancelada', 'revision_manual'));

ALTER TABLE ordenes ADD COLUMN IF NOT EXISTS bloque_creacion BIGINT;

-- De las órdenes anteriores no se sabe el bloque: las que sigan abiertas se revisan a mano en el explorador.
UPDATE ordenes SET estado = 'revision_manual' WHERE bloque_creacion IS NULL AND estado = 'creada';
UPDATE ordenes SET bloque_creacion = 0 WHERE bloque_creacion IS NULL;

ALTER TABLE ordenes ALTER COLUMN bloque_creacion SET NOT NULL;

COMMIT;
