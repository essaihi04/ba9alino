import { useEffect, useRef, lazy, Suspense, type ComponentType } from 'react'
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { useScrollMemory } from './lib/pageState'
import { recordPageVisit } from './lib/pageUsage'
import { useAuthStore } from './store/auth'
import { startOfflineSync } from './lib/offline/salesQueue'
import { startWriteSync } from './lib/offline/writeQueue'
import { startMirrorSync } from './lib/offline/mirror'
import OfflineBanner from './components/OfflineBanner'
import { OfflineModePrompt } from './components/OfflineModeControls'
import { getActiveProfile, routeProfile, PROFILE_HOME } from './lib/activeProfile'
import AutoInputPad from './components/AutoInputPad'
import LoginPage from './pages/LoginPage'
import Layout from './components/Layout'
import ProtectedRoute from './components/ProtectedRoute'
import EmployeeProtectedRoute from './components/EmployeeProtectedRoute'
import SuperAdminProtectedRoute from './components/SuperAdminProtectedRoute'

// Performance : chaque page est un fichier séparé, téléchargé à sa première
// ouverture (avant : un seul fichier de 2,7 Mo pour toute l'application).
// Si une page n'est plus trouvée (nouvelle version déployée pendant que l'app
// était ouverte), on recharge une fois pour récupérer la nouvelle version.
function lazyPage<T extends ComponentType<any>>(loader: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      const mod = await loader()
      try { sessionStorage.removeItem('chunk_reload_done') } catch {}
      return mod
    } catch (error) {
      let alreadyReloaded = false
      try { alreadyReloaded = sessionStorage.getItem('chunk_reload_done') === '1' } catch {}
      if (!alreadyReloaded) {
        try { sessionStorage.setItem('chunk_reload_done', '1') } catch {}
        window.location.reload()
        return new Promise<{ default: T }>(() => {})
      }
      throw error
    }
  })
}

function PageLoading() {
  return (
    <div className="flex items-center justify-center min-h-[50vh]">
      <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600" />
    </div>
  )
}

const DashboardPage = lazyPage(() => import('./pages/DashboardPage'))
const POSPage = lazyPage(() => import('./pages/POSPage'))
const CreditsPage = lazyPage(() => import('./pages/CreditsPage'))
const ClientsPage = lazyPage(() => import('./pages/ClientsPage'))
const OrdersPage = lazyPage(() => import('./pages/OrdersPage'))
const InvoicesPage = lazyPage(() => import('./pages/InvoicesPage'))
const ReturnsPage = lazyPage(() => import('./pages/ReturnsPage'))
const InvoicePage = lazyPage(() => import('./pages/InvoicePage'))
const DeliveryNotePage = lazyPage(() => import('./pages/DeliveryNotePage'))
const DeliveryNotesPage = lazyPage(() => import('./pages/DeliveryNotesPage'))
const ProfilePage = lazyPage(() => import('./pages/ProfilePage'))
const SupplierCreditsPage = lazyPage(() => import('./pages/SupplierCreditsPage'))
const ExpensesPage = lazyPage(() => import('./pages/ExpensesPage'))
const EmployeesPage = lazyPage(() => import('./pages/EmployeesPage'))
const SellerStatsPage = lazyPage(() => import('./pages/SellerStatsPage'))
const CreditNotesPage = lazyPage(() => import('./pages/CreditNotesPage'))
const CouponsPage = lazyPage(() => import('./pages/CouponsPage'))
const PromotionsPage = lazyPage(() => import('./pages/PromotionsPage'))
const ProductsPage = lazyPage(() => import('./pages/ProductsPage'))
const FamiliesPage = lazyPage(() => import('./pages/FamiliesPage'))
const EmployeeAddProductPage = lazyPage(() => import('./pages/employee/EmployeeAddProductPage'))
const StockPage = lazyPage(() => import('./pages/StockPage'))
const PaymentsPage = lazyPage(() => import('./pages/PaymentsPage'))
const SuppliersPage = lazyPage(() => import('./pages/SuppliersPage'))
const PurchasesPage = lazyPage(() => import('./pages/PurchasesPage'))
const WarehousesPage = lazyPage(() => import('./pages/WarehousesPage'))
const StockTransfersPage = lazyPage(() => import('./pages/StockTransfersPage'))
const UserAccountsPage = lazyPage(() => import('./pages/UserAccountsPage'))
const ClientTrackingPage = lazyPage(() => import('./pages/ClientTrackingPage'))
const CommercialDashboardPage = lazyPage(() => import('./pages/commercial/CommercialDashboardPage'))
const CommercialProductsPage = lazyPage(() => import('./pages/commercial/CommercialProductsPage'))
const CommercialClientsPage = lazyPage(() => import('./pages/commercial/CommercialClientsPage'))
const CommercialClientEditPage = lazyPage(() => import('./pages/commercial/CommercialClientEditPage'))
const CommercialOrdersPage = lazyPage(() => import('./pages/commercial/CommercialOrdersPage'))
const CommercialNewOrderPage = lazyPage(() => import('./pages/commercial/CommercialNewOrderPage'))
const CommercialMapPage = lazyPage(() => import('./pages/commercial/CommercialMapPage'))
const CommercialVisitPage = lazyPage(() => import('./pages/commercial/CommercialVisitPage'))
const CommercialPaymentsPage = lazyPage(() => import('./pages/commercial/CommercialPaymentsPage'))
const CommercialPerformancePage = lazyPage(() => import('./pages/commercial/CommercialPerformancePage'))
const CommercialPromotionsPage = lazyPage(() => import('./pages/commercial/CommercialPromotionsPage'))
const CommercialOrdersManagementPage = lazyPage(() => import('./pages/CommercialOrdersManagementPage'))
const EmployeeDashboardPage = lazyPage(() => import('./pages/employee/EmployeeDashboardPage'))
const EmployeeOrdersPage = lazyPage(() => import('./pages/employee/EmployeeOrdersPage'))
const EmployeeInvoicesPage = lazyPage(() => import('./pages/employee/EmployeeInvoicesPage'))
const EmployeeProductsPage = lazyPage(() => import('./pages/employee/EmployeeProductsPage'))
const EmployeeClientsPage = lazyPage(() => import('./pages/employee/EmployeeClientsPage'))
const SuperAdminDashboardPage = lazyPage(() => import('./pages/superadmin/SuperAdminDashboardPage'))
const SuperAdminCreateOrgPage = lazyPage(() => import('./pages/superadmin/SuperAdminCreateOrgPage'))
const ClientOrderLinkPage = lazyPage(() => import('./pages/public/ClientOrderLinkPage'))

// Lien de commande envoyé au client (https://ba9alino.ma/c/<token>) : page
// publique, servie seule (sans connexion, copie hors ligne ni bandeaux de l'app).
const IS_CLIENT_LINK = typeof window !== 'undefined' && window.location.pathname.startsWith('/c/')

function ClientLinkApp() {
  return (
    <Router>
      <Suspense fallback={<PageLoading />}>
        <Routes>
          <Route path="/c/:token" element={<ClientOrderLinkPage />} />
          <Route path="*" element={<ClientOrderLinkPage />} />
        </Routes>
      </Suspense>
    </Router>
  )
}

const LAST_ROUTE_KEY = 'last_route'

/**
 * Mémorise la dernière route consultée et la restaure au démarrage.
 * Sur l'app mobile (Capacitor charge une URL distante), quand Android détruit
 * la WebView et qu'on rouvre l'app, celle-ci recharge l'URL de base "/" et on
 * retombe sur l'accueil, perdant la page en cours (caisse, achat...).
 * Ce composant restaure la dernière page pour rester là où on était.
 *
 * La restauration est liée au profil actif (admin/employé/commercial) : le
 * bouton retour Android peut retraverser des pages d'une ancienne session
 * (ex. dashboard admin) et écraser la dernière route ; sans ce garde-fou, un
 * commercial rouvrait l'app sur l'interface admin.
 */
function RoutePersistence() {
  const location = useLocation()
  const navigate = useNavigate()
  const restoredRef = useRef(false)

  // Restaurer la dernière route une seule fois au chargement de l'app
  useEffect(() => {
    if (restoredRef.current) return
    restoredRef.current = true
    try {
      // On ne restaure que si on a atterri sur la base "/" (rechargement à froid)
      if (location.pathname !== '/') return
      const profile = getActiveProfile()
      const saved = localStorage.getItem(LAST_ROUTE_KEY)
      const savedPath = saved ? saved.split('?')[0] : ''
      if (saved && savedPath !== '/' && (!profile || routeProfile(savedPath) === profile)) {
        navigate(saved, { replace: true })
      } else if (profile) {
        // Dernière route incohérente avec le profil actif : retour à l'accueil du profil
        navigate(PROFILE_HOME[profile], { replace: true })
      }
    } catch {}
  }, [])

  // Sauvegarder la route courante à chaque navigation (hors login et hors base "/")
  useEffect(() => {
    try {
      const path = location.pathname
      if (path === '/' || path.startsWith('/login') || path.endsWith('/login')) return
      // Ne pas écraser la dernière route avec une page d'un autre profil
      const profile = getActiveProfile()
      if (profile && routeProfile(path) !== profile) return
      localStorage.setItem(LAST_ROUTE_KEY, path + location.search)
    } catch {}
  }, [location])

  return null
}

// Historique d'ouverture des pages admin : nourrit la barre de raccourcis
function PageUsageTracker() {
  const { pathname } = useLocation()
  const prevRef = useRef<string | null>(null)
  useEffect(() => {
    recordPageVisit(prevRef.current, pathname)
    prevRef.current = pathname
  }, [pathname])
  return null
}

// Position de défilement de la fenêtre (écrans commercial / employé, sans
// Layout) mémorisée par page et restaurée au retour.
function WindowScrollMemory() {
  useScrollMemory()
  return null
}

function App() {
  return IS_CLIENT_LINK ? <ClientLinkApp /> : <MainApp />
}

function MainApp() {
  const { checkAuth } = useAuthStore()

  useEffect(() => {
    checkAuth()
  }, [checkAuth])

  // Ventes de caisse faites hors ligne : envoyées dès que la connexion revient
  useEffect(() => {
    startOfflineSync()
    startWriteSync()
    startMirrorSync()
  }, [])

  return (
    <Router>
      <RoutePersistence />
      <WindowScrollMemory />
      <PageUsageTracker />
      <AutoInputPad />
      <OfflineBanner />
      <OfflineModePrompt />
      <Suspense fallback={<PageLoading />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />

        {/* SuperAdmin Routes - No Layout */}
        <Route path="/superadmin" element={
          <SuperAdminProtectedRoute>
            <SuperAdminDashboardPage />
          </SuperAdminProtectedRoute>
        } />
        <Route path="/superadmin/organizations/new" element={
          <SuperAdminProtectedRoute>
            <SuperAdminCreateOrgPage />
          </SuperAdminProtectedRoute>
        } />

        {/* Commercial Routes - No Layout */}
        {/* La connexion est unifiée : tous les profils passent par /login (RPC).
            L'ancienne page téléphone est conservée dans le code mais plus routée. */}
        <Route path="/commercial/login" element={<Navigate to="/login" replace />} />
        <Route path="/commercial/dashboard" element={<CommercialDashboardPage />} />
        <Route path="/commercial/products" element={<CommercialProductsPage />} />
        <Route path="/commercial/clients" element={<CommercialClientsPage />} />
        <Route path="/commercial/clients/:id/edit" element={<CommercialClientEditPage />} />
        <Route path="/commercial/orders" element={<CommercialOrdersPage />} />
        <Route path="/commercial/orders/new" element={<CommercialNewOrderPage />} />
        <Route path="/commercial/map" element={<CommercialMapPage />} />
        <Route path="/commercial/visits/new" element={<CommercialVisitPage />} />
        <Route path="/commercial/payments" element={<CommercialPaymentsPage />} />
        <Route path="/commercial/performance" element={<CommercialPerformancePage />} />
        <Route path="/commercial/promotions" element={<CommercialPromotionsPage />} />

        {/* Employee Routes - No Layout */}
        {/* Connexion unifiée : /login (RPC). Ancienne page employé non routée. */}
        <Route path="/employee/login" element={<Navigate to="/login" replace />} />
        <Route path="/employee/dashboard" element={
          <EmployeeProtectedRoute>
            <EmployeeDashboardPage />
          </EmployeeProtectedRoute>
        } />
        <Route path="/employee/orders" element={
          <EmployeeProtectedRoute>
            <EmployeeOrdersPage />
          </EmployeeProtectedRoute>
        } />
        <Route path="/employee/orders/new" element={
          <EmployeeProtectedRoute>
            <Navigate to="/employee/pos" replace />
          </EmployeeProtectedRoute>
        } />
        <Route path="/employee/invoices" element={
          <EmployeeProtectedRoute>
            <EmployeeInvoicesPage />
          </EmployeeProtectedRoute>
        } />
        <Route path="/employee/invoices/new" element={
          <EmployeeProtectedRoute>
            <Navigate to="/employee/pos" replace />
          </EmployeeProtectedRoute>
        } />
        <Route path="/employee/products" element={
          <EmployeeProtectedRoute>
            <EmployeeProductsPage />
          </EmployeeProtectedRoute>
        } />
        <Route path="/employee/products/add" element={
          <EmployeeProtectedRoute>
            <EmployeeAddProductPage />
          </EmployeeProtectedRoute>
        } />
        <Route path="/employee/pos" element={
          <EmployeeProtectedRoute>
            <POSPage mode="employee" />
          </EmployeeProtectedRoute>
        } />
        <Route path="/employee/clients" element={
          <EmployeeProtectedRoute>
            <EmployeeClientsPage />
          </EmployeeProtectedRoute>
        } />
        <Route path="/employee/clients/new" element={
          <EmployeeProtectedRoute>
            <Navigate to="/employee/pos?addClient=1" replace />
          </EmployeeProtectedRoute>
        } />

        <Route
          path="/"
          element={
            <ProtectedRoute>
              <Layout>
                <></>
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <Layout>
                <DashboardPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/pos"
          element={
            <ProtectedRoute>
              <Layout>
                <POSPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/credits"
          element={
            <ProtectedRoute>
              <Layout>
                <CreditsPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/clients"
          element={
            <ProtectedRoute>
              <Layout>
                <ClientsPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/products"
          element={
            <ProtectedRoute>
              <Layout>
                <ProductsPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/families"
          element={
            <ProtectedRoute>
              <Layout>
                <FamiliesPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/warehouses"
          element={
            <ProtectedRoute>
              <Layout>
                <WarehousesPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock"
          element={
            <ProtectedRoute>
              <Layout>
                <StockPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/stock-transfers"
          element={
            <ProtectedRoute>
              <Layout>
                <StockTransfersPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/orders"
          element={
            <ProtectedRoute>
              <Layout>
                <OrdersPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/returns"
          element={
            <ProtectedRoute>
              <Layout>
                <ReturnsPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/invoices"
          element={
            <ProtectedRoute>
              <Layout>
                <InvoicesPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/invoices/create"
          element={
            <ProtectedRoute>
              <Layout>
                <InvoicePage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/invoices/:id/edit"
          element={
            <ProtectedRoute>
              <Layout>
                <InvoicePage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/delivery-notes/create"
          element={
            <ProtectedRoute>
              <Layout>
                <DeliveryNotePage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/delivery-notes"
          element={
            <ProtectedRoute>
              <Layout>
                <DeliveryNotesPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/payments"
          element={
            <ProtectedRoute>
              <Layout>
                <PaymentsPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/suppliers"
          element={
            <ProtectedRoute>
              <Layout>
                <SuppliersPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/purchases"
          element={
            <ProtectedRoute>
              <Layout>
                <PurchasesPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/supplier-credits"
          element={
            <ProtectedRoute>
              <Layout>
                <SupplierCreditsPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/expenses"
          element={
            <ProtectedRoute>
              <Layout>
                <ExpensesPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/employees"
          element={
            <ProtectedRoute>
              <Layout>
                <EmployeesPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/seller-stats"
          element={
            <ProtectedRoute>
              <Layout>
                <SellerStatsPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/user-accounts"
          element={
            <ProtectedRoute>
              <Layout>
                <UserAccountsPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/client-tracking/:clientId"
          element={
            <ProtectedRoute>
              <Layout>
                <ClientTrackingPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/commercial-orders"
          element={
            <ProtectedRoute>
              <Layout>
                <CommercialOrdersManagementPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/commercial-activity"
          element={
            <ProtectedRoute>
              <Layout>
                <CommercialVisitPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/credit-notes"
          element={
            <ProtectedRoute>
              <Layout>
                <CreditNotesPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/coupons"
          element={
            <ProtectedRoute>
              <Layout>
                <CouponsPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/promotions"
          element={
            <ProtectedRoute>
              <Layout>
                <PromotionsPage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/profile"
          element={
            <ProtectedRoute>
              <Layout>
                <ProfilePage />
              </Layout>
            </ProtectedRoute>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
    </Router>
  )
}

export default App
