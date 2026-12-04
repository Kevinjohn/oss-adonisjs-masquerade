import type { Container, ContainerResolver } from '@adonisjs/core/container'
import type { ContainerBindings } from '@adonisjs/core/types'

type Bindings = ContainerBindings
type Resolver = ContainerResolver<Bindings>

/**
 * Register a container singleton that a rejected build does not poison. Fold caches a rejected
 * singleton, so a failed build registers the singleton again before rethrowing; the next `make`
 * builds afresh, and a successful build is shared like any singleton.
 */
export function bindRetryingSingleton<Binding extends keyof Bindings>(
  container: Container<Bindings>,
  binding: Binding,
  factory: (resolver: Resolver) => Promise<Bindings[Binding]>
): void
export function bindRetryingSingleton<Binding extends abstract new (...args: any[]) => unknown>(
  container: Container<Bindings>,
  binding: Binding,
  factory: (resolver: Resolver) => Promise<unknown>
): void
export function bindRetryingSingleton(
  container: Container<Bindings>,
  binding: keyof Bindings,
  factory: (resolver: Resolver) => Promise<unknown>
): void {
  const register = () =>
    container.singleton(binding, async (resolver) => {
      try {
        return (await factory(resolver)) as Bindings[keyof Bindings]
      } catch (error) {
        register()
        throw error
      }
    })
  register()
}
