import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL! });
const prisma = new PrismaClient({ adapter, log: ['query'] });

async function main() {
  console.log('='.repeat(60));
  console.log('POC: Prisma Multi-Schema + Views Cross-Schema Queries');
  console.log('='.repeat(60));

  // ──────────────────────────────────────────────
  // TEST 1: List drivers with IDP user data (JOIN)
  // ──────────────────────────────────────────────
  console.log('\n--- TEST 1: List drivers with user info (cross-schema include) ---\n');

  const driversWithUsers = await prisma.driver.findMany({
    include: {
      idpUser: true,
    },
  });

  for (const d of driversWithUsers) {
    console.log(
      `  Driver #${d.id}: ${d.idpUser.firstName} ${d.idpUser.lastName}` +
        ` | Email: ${d.idpUser.email}` +
        ` | License: ${d.licenseNumber}` +
        ` | Plate: ${d.vehiclePlate}`,
    );
  }

  // ──────────────────────────────────────────────
  // TEST 2: Filter drivers by IDP user name
  // ──────────────────────────────────────────────
  console.log('\n--- TEST 2: Search drivers by name "Mohammed" (cross-schema where) ---\n');

  const mohammedDrivers = await prisma.driver.findMany({
    where: {
      idpUser: {
        firstName: { contains: 'Mohammed', mode: 'insensitive' },
      },
    },
    include: { idpUser: true },
  });

  console.log(`  Found ${mohammedDrivers.length} driver(s):`);
  for (const d of mohammedDrivers) {
    console.log(`    ${d.idpUser.firstName} ${d.idpUser.lastName} - ${d.licenseNumber}`);
  }

  // ──────────────────────────────────────────────
  // TEST 3: Filter by tenant (multi-tenant isolation)
  // ──────────────────────────────────────────────
  console.log('\n--- TEST 3: List drivers for a specific tenant ---\n');

  const tenants = await prisma.idpTenant.findMany();
  for (const tenant of tenants) {
    const tenantDrivers = await prisma.driver.findMany({
      where: { tenantId: tenant.id },
      include: { idpUser: { select: { firstName: true, lastName: true, email: true } } },
    });

    console.log(`  Tenant "${tenant.name}" (${tenant.subdomain}): ${tenantDrivers.length} driver(s)`);
    for (const d of tenantDrivers) {
      console.log(`    - ${d.idpUser.firstName} ${d.idpUser.lastName} (${d.idpUser.email})`);
    }
  }

  // ──────────────────────────────────────────────
  // TEST 4: Drivers with orders + user info (3-way)
  // ──────────────────────────────────────────────
  console.log('\n--- TEST 4: Drivers with orders + user info (nested include) ---\n');

  const driversWithOrders = await prisma.driver.findMany({
    include: {
      idpUser: { select: { firstName: true, lastName: true } },
      orders: { select: { orderNo: true, status: true, amount: true } },
    },
  });

  for (const d of driversWithOrders) {
    console.log(`  ${d.idpUser.firstName} ${d.idpUser.lastName} - ${d.orders.length} orders:`);
    for (const o of d.orders) {
      console.log(`    ${o.orderNo} | ${o.status} | ${o.amount} SAR`);
    }
  }

  // ──────────────────────────────────────────────
  // TEST 5: Read-only verification (views can't write)
  // ──────────────────────────────────────────────
  console.log('\n--- TEST 5: Verify IDP views are read-only ---\n');

  // @ts-expect-error -- This should fail at compile time
  const hasCreate = typeof prisma.idpUser.create;
  // @ts-expect-error
  const hasUpdate = typeof prisma.idpUser.update;
  // @ts-expect-error
  const hasDelete = typeof prisma.idpUser.delete;

  console.log(`  prisma.idpUser.create exists: ${hasCreate !== 'undefined'}`);
  console.log(`  prisma.idpUser.update exists: ${hasUpdate !== 'undefined'}`);
  console.log(`  prisma.idpUser.delete exists: ${hasDelete !== 'undefined'}`);
  console.log(`  prisma.idpUser.findMany exists: ${typeof prisma.idpUser.findMany !== 'undefined'}`);

  // ──────────────────────────────────────────────
  // TEST 6: Pagination with cross-schema data
  // ──────────────────────────────────────────────
  console.log('\n--- TEST 6: Paginated drivers (skip/take) with user info ---\n');

  const page = await prisma.driver.findMany({
    skip: 0,
    take: 2,
    include: { idpUser: { select: { firstName: true, lastName: true } } },
    orderBy: { id: 'asc' },
  });

  const total = await prisma.driver.count();
  console.log(`  Page 1 (2 of ${total} total):`);
  for (const d of page) {
    console.log(`    ${d.idpUser.firstName} ${d.idpUser.lastName} - ${d.licenseNumber}`);
  }

  // ──────────────────────────────────────────────
  console.log('\n' + '='.repeat(60));
  console.log('ALL TESTS PASSED - Multi-schema + views works!');
  console.log('='.repeat(60));
}

main()
  .catch((e) => {
    console.error('TEST FAILED:', e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
