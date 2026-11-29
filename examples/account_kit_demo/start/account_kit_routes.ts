import app from '@adonisjs/core/services/app'
import router from '@adonisjs/core/services/router'
import { AccountKit } from '@kevinjohn/adonisjs-account-kit'
import managedRoutes from '@kevinjohn/adonisjs-account-kit/services/managed_routes'
import { sessionGuard } from '#services/account_kit_guard'
import { parseProfileInput } from '#services/account_kit_profile_input'

managedRoutes.register(router, {
  prefix: '/kit',
  enabled: ['authentication', 'emailPasswordManagement'],
  except: [
    'account.profile.show',
    'account.password.change',
    'auth.emailChange.inspect',
    'auth.emailChange.complete',
  ],
  extensions: { profile: { validate: async (ctx) => parseProfileInput(ctx.request.body()) } },
  kit: () => app.container.make(AccountKit),
  guard: sessionGuard,
})
