import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import AdminLayout from './components/layout/AdminLayout.jsx'
import ProtectedRoute from './components/common/ProtectedRoute.jsx'
import ClassroomsPage from './pages/classrooms/ClassroomsPage.jsx'
import DashboardPage from './pages/dashboard/DashboardPage.jsx'
import LoginPage from './pages/auth/LoginPage.jsx'

const AcademicPage = lazy(() => import('./pages/academic/AcademicPage.jsx'))
const FacultyPage = lazy(() => import('./pages/faculty/FacultyPage.jsx'))
const SubjectsPage = lazy(() => import('./pages/subjects/SubjectsPage.jsx'))
const TimetablePage = lazy(() => import('./pages/timetable/TimetablePage.jsx'))
const SavedTimetablesPage = lazy(() => import('./pages/timetable/SavedTimetablesPage.jsx'))
const FacultyTimetablePage = lazy(() => import('./pages/timetable/FacultyTimetablePage.jsx'))
const lazyPageFallback = <main><p role="status">Loading page…</p></main>

function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<ProtectedRoute />}>
        <Route element={<AdminLayout />}>
          <Route path="/" element={<Navigate to="/dashboard" replace />} />
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/academic" element={<Suspense fallback={lazyPageFallback}><AcademicPage /></Suspense>} />
          <Route path="/faculty" element={
            <Suspense fallback={<main className="faculty-page"><p role="status">Loading faculty…</p></main>}>
              <FacultyPage />
            </Suspense>
          } />
          <Route path="/subjects" element={<Suspense fallback={lazyPageFallback}><SubjectsPage /></Suspense>} />
          <Route path="/classrooms" element={<ClassroomsPage />} />
          <Route path="/timetable" element={<Suspense fallback={lazyPageFallback}><TimetablePage /></Suspense>} />
          <Route path="/saved-timetables" element={<Suspense fallback={lazyPageFallback}><SavedTimetablesPage /></Suspense>} />
          <Route path="/faculty-timetable" element={<Suspense fallback={lazyPageFallback}><FacultyTimetablePage /></Suspense>} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
  )
}

export default App
