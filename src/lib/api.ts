// Thin wrapper over the preload bridge.
export const bridge = window.graphite

export function call<T = any>(name: string, args?: Record<string, any>): Promise<T> {
  return bridge.call<T>(name, args)
}
