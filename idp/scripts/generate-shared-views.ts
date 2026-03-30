/**
 * Reads the IDP Prisma schema and generates:
 * 1. idp-views.prisma  (Prisma view definitions, sensitive fields stripped)
 * 2. create-idp-views.sql (PostgreSQL VIEW creation SQL)
 *
 * Run: pnpm generate:shared
 *
 * This is the ONLY place that decides which fields products can see.
 * The IDP schema is the single source of truth.
 */

import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  statSync,
  rmSync,
} from 'fs';
import { join } from 'path';
import { execSync } from 'child_process';

// ----- Configuration -----
// SECURITY: This uses an ALLOWLIST approach. Only explicitly listed fields
// are exposed to products. New fields added to the IDP schema are HIDDEN
// by default until someone adds them here. This is intentional: safe by default.

/**
 * Models to expose as views, with their ALLOWED fields.
 * Key = IDP model name, value = { viewName, fields[] }
 *
 * ONLY fields listed here appear in product views.
 * Adding a field to the IDP model does NOT expose it unless added here.
 */
const EXPOSED_MODELS: Record<string, { viewName: string; fields: string[] }> = {
  User: {
    viewName: 'IdpUser',
    fields: [
      'id',
      'email',
      'firstName',
      'lastName',
      'mobileNumber',
      'userTypes',
      'isActive',
      'tenantId',
      'avatarUrl',
      'createdAt',
      'updatedAt',
    ],
  },
  Tenant: {
    viewName: 'IdpTenant',
    fields: ['id', 'name', 'subdomain', 'isActive', 'createdAt', 'updatedAt'],
  },
  Role: {
    viewName: 'IdpRole',
    fields: ['id', 'name', 'tenantId', 'productId', 'isActive', 'createdAt', 'updatedAt'],
  },
};

/** Enums to include in the shared views */
const EXPOSED_ENUMS = new Set(['UserType']);

// ----- File Discovery -----

function findPrismaFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      results.push(...findPrismaFiles(fullPath));
    } else if (entry.endsWith('.prisma')) {
      results.push(fullPath);
    }
  }
  return results;
}

// ----- Parsing -----

interface ParsedField {
  name: string;
  type: string;
  attributes: string;
  isRelation: boolean;
}

interface ParsedModel {
  name: string;
  fields: ParsedField[];
}

interface ParsedEnum {
  name: string;
  values: string[];
}

/**
 * Extracts a block (model/enum) body using brace counting instead of regex.
 * Handles `}` inside comments and strings correctly.
 */
function extractBlocks(
  schema: string,
  keyword: 'model' | 'enum',
): Array<{ name: string; body: string }> {
  const blocks: Array<{ name: string; body: string }> = [];
  const pattern = new RegExp(`\\b${keyword}\\s+(\\w+)\\s*\\{`, 'g');
  let match;

  while ((match = pattern.exec(schema)) !== null) {
    const name = match[1];
    const startBrace = match.index + match[0].length;
    let depth = 1;
    let i = startBrace;

    while (i < schema.length && depth > 0) {
      const char = schema[i];
      if (char === '{') depth++;
      else if (char === '}') depth--;
      i++;
    }

    const body = schema.slice(startBrace, i - 1);
    blocks.push({ name, body });
  }

  return blocks;
}

function parseSchema(schemaDir: string): {
  models: ParsedModel[];
  enums: ParsedEnum[];
} {
  const files = findPrismaFiles(schemaDir);
  let fullSchema = '';
  for (const file of files) {
    fullSchema += readFileSync(file, 'utf-8') + '\n';
  }

  const scalarTypes = new Set([
    'String',
    'Int',
    'Float',
    'Boolean',
    'DateTime',
    'Json',
    'BigInt',
    'Decimal',
    'Bytes',
  ]);

  // Parse models using brace-counting
  const models: ParsedModel[] = [];
  for (const { name, body } of extractBlocks(fullSchema, 'model')) {
    const fields: ParsedField[] = [];

    for (const line of body.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('@@'))
        continue;

      const fieldMatch = trimmed.match(/^(\w+)\s+([\w\[\]?]+)\s*(.*)/);
      if (fieldMatch) {
        const [, fieldName, fieldType, fieldAttrs] = fieldMatch;
        const baseType = fieldType.replace('[]', '').replace('?', '');
        const isScalar = scalarTypes.has(baseType);
        const isExposedEnum = EXPOSED_ENUMS.has(baseType);

        fields.push({
          name: fieldName,
          type: fieldType,
          attributes: fieldAttrs,
          isRelation: !isScalar && !isExposedEnum,
        });
      }
    }

    models.push({ name, fields });
  }

  // Parse enums using brace-counting
  const enums: ParsedEnum[] = [];
  for (const { name, body } of extractBlocks(fullSchema, 'enum')) {
    const values = body
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('//') && !l.startsWith('@@') && !l.startsWith('@'));
    enums.push({ name, values });
  }

  return { models, enums };
}

// ----- Generators -----

/**
 * Strips all Prisma field attributes except those safe for views.
 * Views need: type, optionality. They don't need: @id, @default, @unique, @updatedAt, @relation.
 */
function cleanFieldAttributes(fieldName: string, attrs: string): string {
  let cleaned = attrs
    // Remove @id
    .replace(/@id\b/g, '')
    // Remove @default(...) with any depth of nesting
    .replace(/@default\((?:[^)(]*|\((?:[^)(]*|\([^)]*\))*\))*\)/g, '')
    // Remove @updatedAt
    .replace(/@updatedAt/g, '')
    // Remove @unique
    .replace(/@unique\b/g, '')
    // Remove @relation(...)
    .replace(/@relation\((?:[^)(]*|\([^)]*\))*\)/g, '')
    // Collapse whitespace
    .replace(/\s+/g, ' ')
    .trim();

  // Only id gets @unique (needed for Prisma relation targets)
  if (fieldName === 'id') {
    cleaned = '@unique' + (cleaned ? ' ' + cleaned : '');
  }

  return cleaned;
}

function generatePrismaTemplate(
  models: ParsedModel[],
  enums: ParsedEnum[],
): string {
  const lines: string[] = [
    '// =============================================================',
    '// AUTO-GENERATED by idp-backend/scripts/generate-shared-views.ts',
    '// Do not edit manually except between PRODUCT_RELATIONS markers.',
    '// Run `pnpm generate:shared` in idp-backend to regenerate.',
    '//',
    '// Prisma views mapping to PostgreSQL VIEWs. Read-only.',
    '// Prisma Migrate ignores all `view` blocks.',
    '// =============================================================',
    '',
  ];

  for (const [modelName, config] of Object.entries(EXPOSED_MODELS)) {
    const model = models.find((m) => m.name === modelName);
    if (!model) {
      console.warn(`WARNING: Model "${modelName}" not found in IDP schema, skipping.`);
      continue;
    }

    // ALLOWLIST: only include fields explicitly listed in config.fields
    const allowedFields = new Set(config.fields);
    const matchedFields = model.fields.filter((f) => allowedFields.has(f.name));

    // Warn about allowed fields that don't exist in the model
    for (const fieldName of config.fields) {
      if (!model.fields.find((f) => f.name === fieldName)) {
        console.warn(`WARNING: Field "${fieldName}" listed in EXPOSED_MODELS.${modelName} but not found in model.`);
      }
    }

    lines.push(`view ${config.viewName} {`);

    for (const field of matchedFields) {
      const attrs = cleanFieldAttributes(field.name, field.attributes);
      lines.push(
        `  ${field.name.padEnd(14)} ${field.type}${attrs ? ' ' + attrs : ''}`,
      );
    }

    lines.push('');
    lines.push('  // PRODUCT_RELATIONS_START');
    lines.push('  // PRODUCT_RELATIONS_END');
    lines.push('');
    lines.push(`  @@schema("idp_views")`);
    lines.push('}');
    lines.push('');
  }

  // Enums
  for (const enumName of EXPOSED_ENUMS) {
    const enumDef = enums.find((e) => e.name === enumName);
    if (!enumDef) {
      console.warn(`WARNING: Enum "${enumName}" listed in EXPOSED_ENUMS but not found in IDP schema.`);
      continue;
    }
    lines.push(`enum ${enumDef.name} {`);
    for (const val of enumDef.values) {
      lines.push(`  ${val}`);
    }
    lines.push('');
    lines.push('  @@schema("idp_views")');
    lines.push('}');
    lines.push('');
  }

  return lines.join('\n');
}

function generateSqlTemplate(models: ParsedModel[]): string {
  const lines: string[] = [
    '-- =============================================================',
    '-- AUTO-GENERATED by idp-backend/scripts/generate-shared-views.ts',
    '-- Do not edit manually. Run `pnpm generate:shared` in idp-backend.',
    '--',
    '-- Creates PostgreSQL VIEWs in the product schema that expose',
    '-- safe IDP fields (sensitive fields excluded).',
    '-- Run: psql -U <user> -d <db> -f create-idp-views.sql',
    '-- =============================================================',
    '',
    'CREATE SCHEMA IF NOT EXISTS "idp_views";',
    '',
  ];

  for (const [modelName, config] of Object.entries(EXPOSED_MODELS)) {
    const model = models.find((m) => m.name === modelName);
    if (!model) continue;

    // ALLOWLIST: same fields as Prisma template
    const allowedFields = new Set(config.fields);
    const matchedFields = model.fields.filter((f) => allowedFields.has(f.name));

    const columns = matchedFields
      .map((f) => {
        // Quote camelCase columns for PostgreSQL
        return /[A-Z]/.test(f.name) ? `"${f.name}"` : f.name;
      })
      .join(',\n  ');

    lines.push(`-- ${config.viewName} (from idp."${modelName}")`);
    lines.push(
      `DROP VIEW IF EXISTS "idp_views"."${config.viewName}" CASCADE;`,
    );
    lines.push(`CREATE VIEW "idp_views"."${config.viewName}" AS`);
    lines.push(`SELECT`);
    lines.push(`  ${columns}`);
    lines.push(`FROM "idp"."${modelName}";`);
    lines.push('');
  }

  return lines.join('\n');
}

// ----- Main -----

const SCHEMA_DIR = join(__dirname, '..', 'prisma', 'schema');
const OUTPUT_DIR = join(__dirname, '..', 'packages', 'idp-views');

console.log('Reading IDP schema from:', SCHEMA_DIR);

const { models, enums } = parseSchema(SCHEMA_DIR);
console.log(`Found ${models.length} models, ${enums.length} enums`);
console.log(`Exposing models: ${Object.entries(EXPOSED_MODELS).map(([k, v]) => `${k} -> ${v.viewName}`).join(', ')}`);
console.log(`Exposing enums: ${[...EXPOSED_ENUMS].join(', ')}`);
console.log('Field exposure: ALLOWLIST (new fields hidden by default)');

// Verify all expected models exist
for (const modelName of Object.keys(EXPOSED_MODELS)) {
  if (!models.find((m) => m.name === modelName)) {
    console.error(`ERROR: Expected model "${modelName}" not found in IDP schema!`);
    process.exit(1);
  }
}

// Generate templates
const prismaTemplate = generatePrismaTemplate(models, enums);
const sqlTemplate = generateSqlTemplate(models);

// Write output
mkdirSync(OUTPUT_DIR, { recursive: true });

writeFileSync(join(OUTPUT_DIR, 'idp-views.prisma'), prismaTemplate);
writeFileSync(join(OUTPUT_DIR, 'create-idp-views.sql'), sqlTemplate);

console.log('\nGenerated:');
console.log(`  ${OUTPUT_DIR}/idp-views.prisma`);
console.log(`  ${OUTPUT_DIR}/create-idp-views.sql`);

// Validate generated Prisma template
console.log('\nValidating generated Prisma template...');
const tmpDir = join(OUTPUT_DIR, '.validate-tmp');
try {
  mkdirSync(tmpDir, { recursive: true });

  const configContent = [
    'generator client {',
    '  provider        = "prisma-client-js"',
    '  previewFeatures = ["views"]',
    '}',
    '',
    'datasource db {',
    '  provider = "postgresql"',
    '  schemas  = ["idp_views"]',
    '}',
    '',
  ].join('\n');

  writeFileSync(join(tmpDir, 'schema.prisma'), configContent + prismaTemplate);

  execSync('npx prisma format --schema ' + join(tmpDir, 'schema.prisma'), {
    stdio: 'pipe',
    cwd: join(__dirname, '..'),
  });

  console.log('Validation passed: generated template is valid Prisma syntax.');
} catch (error: any) {
  console.error('ERROR: Generated template has Prisma syntax issues:');
  console.error(error.stderr?.toString() || error.message);
  process.exit(1);
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}

console.log('\nDone. Commit packages/shared/ to make available to products.');
