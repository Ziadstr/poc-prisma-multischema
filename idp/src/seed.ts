import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL! });
const prisma = new PrismaClient({ adapter });

async function main() {
  console.log('Seeding IDP data...\n');

  // Create tenants
  const tenant1 = await prisma.tenant.upsert({
    where: { subdomain: 'total' },
    update: {},
    create: {
      name: 'Total Energies',
      subdomain: 'total',
    },
  });

  const tenant2 = await prisma.tenant.upsert({
    where: { subdomain: 'unigas' },
    update: {},
    create: {
      name: 'UniGas',
      subdomain: 'unigas',
    },
  });

  console.log('Tenants created:', tenant1.name, tenant2.name);

  // Create users (drivers + admin) - idempotent via upsert
  const admin = await prisma.user.upsert({
    where: { email_tenantId: { email: 'admin@total.sa', tenantId: tenant1.id } },
    update: {},
    create: {
      email: 'admin@total.sa',
      firstName: 'Ziad',
      lastName: 'Al-Sharif',
      password: '$2b$10$fakehash_admin_padding_to_60chars_000000000000000',
      userTypes: ['TENANT_ADMIN'],
      tenantId: tenant1.id,
    },
  });

  const driver1 = await prisma.user.upsert({
    where: { email_tenantId: { email: 'mohammed@total.sa', tenantId: tenant1.id } },
    update: {},
    create: {
      email: 'mohammed@total.sa',
      firstName: 'Mohammed',
      lastName: 'Ali',
      mobileNumber: '+966500000001',
      password: '$2b$10$fakehash_driver1_padding_to_60chars_0000000000000',
      pin: '$2b$10$fakehash_pin1_padding_to_60_characters_000000000000',
      userTypes: ['DRIVER'],
      tenantId: tenant1.id,
    },
  });

  const driver2 = await prisma.user.upsert({
    where: { email_tenantId: { email: 'ahmed@total.sa', tenantId: tenant1.id } },
    update: {},
    create: {
      email: 'ahmed@total.sa',
      firstName: 'Ahmed',
      lastName: 'Hassan',
      mobileNumber: '+966500000002',
      password: '$2b$10$fakehash_driver2_padding_to_60chars_0000000000000',
      pin: '$2b$10$fakehash_pin2_padding_to_60_characters_000000000000',
      userTypes: ['DRIVER'],
      tenantId: tenant1.id,
    },
  });

  const driver3 = await prisma.user.upsert({
    where: { email_tenantId: { email: 'khalid@unigas.sa', tenantId: tenant2.id } },
    update: {},
    create: {
      email: 'khalid@unigas.sa',
      firstName: 'Khalid',
      lastName: 'Omar',
      mobileNumber: '+966500000003',
      password: '$2b$10$fakehash_driver3_padding_to_60chars_0000000000000',
      pin: '$2b$10$fakehash_pin3_padding_to_60_characters_000000000000',
      userTypes: ['DRIVER'],
      tenantId: tenant2.id,
    },
  });

  // Create a role - use findFirst + create pattern for nullable compound unique
  const existingRole = await prisma.role.findFirst({
    where: { name: 'Fleet Manager', tenantId: tenant1.id, productId: null },
  });
  if (!existingRole) {
    await prisma.role.create({
      data: { name: 'Fleet Manager', tenantId: tenant1.id },
    });
  }

  console.log('Users created:');
  console.log(`  Admin: ${admin.firstName} ${admin.lastName} (${admin.id})`);
  console.log(`  Driver: ${driver1.firstName} ${driver1.lastName} (${driver1.id})`);
  console.log(`  Driver: ${driver2.firstName} ${driver2.lastName} (${driver2.id})`);
  console.log(`  Driver: ${driver3.firstName} ${driver3.lastName} (${driver3.id})`);
  console.log('\nIDP seed complete.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
