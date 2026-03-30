#!/usr/bin/env bash
# =============================================================
# Copies idp-views.prisma from this package (submodule) into the
# product's prisma/schema/ directory, injecting product-specific
# relations from a config file.
#
# Usage (from product root):
#   ./idp-views/add-relations.sh
#
# Reads:  ./idp-views/idp-views.prisma (submodule source)
#         ./idp-relations.conf          (product relations)
# Writes: ./prisma/schema/idp-views.prisma (Prisma reads this)
# =============================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
SOURCE="${SCRIPT_DIR}/idp-views.prisma"
OUTPUT="${PROJECT_DIR}/prisma/schema/idp-views.prisma"
RELATIONS="${PROJECT_DIR}/idp-relations.conf"

if [[ ! -f "${SOURCE}" ]]; then
  echo "ERROR: ${SOURCE} not found. Run 'pnpm generate:shared' in idp-backend first."
  exit 1
fi

if [[ ! -f "${RELATIONS}" ]]; then
  echo "No idp-relations.conf found. Copying views without relations."
  cp "${SOURCE}" "${OUTPUT}"
  echo "Generated: ${OUTPUT}"
  exit 0
fi

echo "Generating idp-views.prisma with product relations..."

current_view=""
while IFS= read -r line; do
  if [[ "${line}" =~ ^view[[:space:]]+([A-Za-z0-9_]+) ]]; then
    current_view="${BASH_REMATCH[1]}"
  fi

  printf '%s\n' "${line}"

  if [[ "${line}" == *"PRODUCT_RELATIONS_START"* && -n "${current_view}" ]]; then
    while IFS=: read -r view_name relation_def; do
      [[ -z "${view_name}" || "${view_name}" == \#* ]] && continue
      if [[ "${view_name}" == "${current_view}" ]]; then
        printf '  %s\n' "${relation_def}"
      fi
    done < "${RELATIONS}"
  fi
done < "${SOURCE}" > "${OUTPUT}"

echo "Generated: ${OUTPUT}"
