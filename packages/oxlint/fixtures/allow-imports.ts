// vite.config.ts lints this file with `Preset.base({ allowImports: ["zod", "prisma"] })`'s
// restrictions: the allowed libraries pass with their subpaths and scope, and the rest stay.
import { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { z as z4 } from "zod/v4";
// oxlint-disable-next-line eslint/no-restricted-imports -- fixture: a library still restricted
import { object } from "yup";
// oxlint-disable-next-line eslint/no-restricted-imports -- fixture: a pattern group still restricted
import { either } from "io-ts/Either";

export const kept = [PrismaClient, z, z4, object, either];
