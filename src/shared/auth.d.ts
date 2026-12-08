declare module '#auth-utils' {
  interface User {
    id: number
    email: string
    name: string
    role: 'ops' | 'supervisor' | 'admin'
  }
}
export {}
