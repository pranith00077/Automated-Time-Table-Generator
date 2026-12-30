import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import AdminLayout from './components/layout/AdminLayout.jsx'
import FacultyLayout from './components/layout/FacultyLayout.jsx'
import ProtectedRoute from './components/common/ProtectedRoute.jsx'
import ClassroomsPage from './pages/classrooms/ClassroomsPage.jsx'
import LoginPage from './pages/auth/LoginPage.jsx'

const DashboardPage = lazy(() => import('./pages/dashboard/DashboardPage.jsx'))
const AcademicPage = lazy(() => import('./pages/academic/AcademicPage.jsx'))
const FacultyPage = lazy(() => import('./pages/faculty/FacultyPage.jsx'))
const FacultyIdentityMappingsPage = lazy(() => import('./pages/faculty/FacultyIdentityMappingsPage.jsx'))
const SubjectsPage = lazy(() => import('./pages/subjects/SubjectsPage.jsx'))
const TimetablePage = lazy(() => import('./pages/timetable/TimetablePage.jsx'))
const SavedTimetablesPage = lazy(() => import('./pages/timetable/SavedTimetablesPage.jsx'))
const FacultyTimetablePage = lazy(() => import('./pages/timetable/FacultyTimetablePage.jsx'))
const FacultyFeedbackPage = lazy(() => import('./pages/timetable/FacultyFeedbackPage.jsx'))
const MyFacultyTimetablePage = lazy(() => import('./pages/timetable/MyFacultyTimetablePage.jsx'))
const AdminFeedbackPage = lazy(() => import('./pages/timetable/AdminFeedbackPage.jsx'))
const lazyPageFallback = <main className="brand-loading" role="status">Loading JNTUA ATP…</main>

function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<ProtectedRoute role="administrator" />}>
        <Route element={<AdminLayout />}>
          <Route path="/" element={<Navigate to="/dashboard" replace />} />
          <Route path="/dashboard" element={<Suspense fallback={lazyPageFallback}><DashboardPage /></Suspense>} />
          <Route path="/academic" element={<Suspense fallback={lazyPageFallback}><AcademicPage /></Suspense>} />
          <Route path="/faculty" element={
            <Suspense fallback={<main className="faculty-page"><p role="status">Loading faculty…</p></main>}>
              <FacultyPage />
            </Suspense>
          } />
          <Route path="/faculty-identities" element={<Suspense fallback={lazyPageFallback}><FacultyIdentityMappingsPage /></Suspense>} />
          <Route path="/subjects" element={<Suspense fallback={lazyPageFallback}><SubjectsPage /></Suspense>} />
          <Route path="/classrooms" element={<ClassroomsPage />} />
          <Route path="/timetable" element={<Suspense fallback={lazyPageFallback}><TimetablePage /></Suspense>} />
          <Route path="/saved-timetables" element={<Suspense fallback={lazyPageFallback}><SavedTimetablesPage /></Suspense>} />
          <Route path="/faculty-timetable" element={<Suspense fallback={lazyPageFallback}><FacultyTimetablePage /></Suspense>} />
          <Route path="/feedback" element={<Suspense fallback={lazyPageFallback}><AdminFeedbackPage /></Suspense>} />
        </Route>
      </Route>
      <Route element={<ProtectedRoute role="faculty" />}>
        <Route element={<FacultyLayout />}>
          <Route path="/my-timetable" element={<Suspense fallback={lazyPageFallback}><MyFacultyTimetablePage /></Suspense>} />
          <Route path="/faculty-review" element={<Suspense fallback={lazyPageFallback}><FacultyFeedbackPage /></Suspense>} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
  )
}

export default App
