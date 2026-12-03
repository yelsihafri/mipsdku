// src/components/Navbar.jsx
// Menu navigasi, nama user yang sedang login, dan tombol keluar.

import { NavLink } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'

export default function Navbar() {
  const { user, logout } = useAuth()

  return (
    <header className="navbar-wrap">
      <div className="navbar">
        <NavLink className="brand" to="/" aria-label="Toko Online, beranda">
          <span className="brand-mark">T</span>
          <span>Toko<span className="brand-light">Kita</span></span>
        </NavLink>
        <nav aria-label="Navigasi utama">
          <NavLink to="/" end>
            Produk
          </NavLink>
          <NavLink to="/cart">
            Keranjang <span className="nav-arrow">↗</span>
          </NavLink>
        </nav>

        {user ? (
          <div className="user">
            <span>
              {user.name}
              {user.role === 'admin' && ' (admin)'}
            </span>
            <button type="button" onClick={logout}>
              Keluar
            </button>
          </div>
        ) : (
          <NavLink className="nav-login" to="/login">
            Masuk
          </NavLink>
        )}
      </div>
    </header>
  )
}
