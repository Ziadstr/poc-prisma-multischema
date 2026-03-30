import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL! });
const prisma = new PrismaClient({ adapter });

async function main() {
  console.log('Seeding product data...\n');

  // First, read IDP users to get their IDs (proving cross-schema read works)
  const idpUsers = await prisma.idpUser.findMany({
    where: { userTypes: { has: 'DRIVER' } },
  });

  console.log(`Found ${idpUsers.length} drivers in IDP:\n`);
  for (const user of idpUsers) {
    console.log(`  ${user.firstName} ${user.lastName} (${user.email}) - tenant: ${user.tenantId}`);
  }

  // Create driver profiles in product DB, linked to IDP users
  for (const user of idpUsers) {
    const licenseNo = `DL-${Math.floor(Math.random() * 900000) + 100000}`;
    const plate = `KSA-${Math.floor(Math.random() * 9000) + 1000}`;

    await prisma.driver.upsert({
      where: { idpUserId: user.id },
      update: {},
      create: {
        idpUserId: user.id,
        licenseNumber: licenseNo,
        vehiclePlate: plate,
        tenantId: user.tenantId!,
      },
    });
  }

  // Create some orders - idempotent via upsert
  const drivers = await prisma.driver.findMany();
  for (const driver of drivers) {
    for (let i = 1; i <= 3; i++) {
      await prisma.order.upsert({
        where: { orderNo: `ORD-${driver.id}-${i}` },
        update: {},
        create: {
          orderNo: `ORD-${driver.id}-${i}`,
          driverId: driver.id,
          status: i === 1 ? 'DELIVERED' : i === 2 ? 'IN_TRANSIT' : 'PENDING',
          amount: Math.floor(Math.random() * 5000) + 500,
          tenantId: driver.tenantId,
        },
      });
    }
  }

  console.log(`\nCreated ${drivers.length} driver profiles with 3 orders each.`);
  console.log('Product seed complete.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
