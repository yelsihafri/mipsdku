import { createApp } from './app.js'

const PORT = process.env.PORT ?? 8080

createApp().listen(PORT, (error) => {
  if (error) {
    console.error(`Gateway gagal berjalan: ${error.message}`)
    process.exit(1)
  }

  console.log(`Gateway di http://localhost:${PORT}`)
})
