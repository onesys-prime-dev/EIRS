import { Controller, Get } from '@nestjs/common';
import { BRANCH_SCOPED, PERMISSIONS, ROLES, STEP_UP, type Permission } from '@eirs/shared';
import { RequirePermission } from '../../common/decorators.js';

/** The role and permission matrix, read-only (api-and-screens §1; settings → Users and roles). */
@Controller('api/roles')
export class RolesController {
  @Get()
  @RequirePermission('user.view')
  list() {
    return {
      permissions: (Object.keys(PERMISSIONS) as Permission[]).map((code) => ({
        code,
        description: PERMISSIONS[code],
        branchScoped: BRANCH_SCOPED.has(code),
        stepUp: STEP_UP.has(code),
      })),
      roles: ROLES.filter((r) => r.scope === 'company').map((r) => ({
        code: r.code,
        name: r.name,
        permissions: [...r.permissions].sort(),
      })),
    };
  }
}
