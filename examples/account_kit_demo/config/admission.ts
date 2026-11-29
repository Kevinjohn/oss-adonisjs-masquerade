import { defineConfig } from '@kevinjohn/adonisjs-account-admission'

export default defineConfig({
  approval: {
    required: true,
    // Example only: any admitted account may decide and list every admission. A real host
    // authorizes these for its administrators, as Account Admission's deny-by-default stub expects.
    authorize: {
      decide: async () => true,
      list: async () => true,
    },
  },
})
