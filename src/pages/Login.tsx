import React, { useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { Eye, EyeOff, CheckCircle2 } from 'lucide-react';
import toast from 'react-hot-toast';

interface LoginProps {
  initialView?: 'login' | 'signup' | 'reset';
}

const Login: React.FC<LoginProps> = ({ initialView }) => {
  const location = useLocation();
  const searchParams = new URLSearchParams(location.search);
  const viewFromQuery = searchParams.get('mode') || searchParams.get('view');
  
  const [view, setView] = useState<'login' | 'signup' | 'reset'>(
    initialView || (viewFromQuery === 'signup' || viewFromQuery === 'reset' ? viewFromQuery : 'login')
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const { login, loginWithGoogle, signup, resetPassword, loading: authLoading } = useAuth();
  const navigate = useNavigate();

  const from = location.state?.from?.pathname || '/';

  const isBusy = loading || authLoading;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) {
      toast.error('Please fill in your email address');
      return;
    }
    if (view !== 'reset' && !password) {
      toast.error('Please enter a password');
      return;
    }

    setLoading(true);
    try {
      if (view === 'login') {
        await login(email, password);
        navigate(from, { replace: true });
      } else if (view === 'signup') {
        if (password.length < 6) {
          toast.error('Password must be at least 6 characters');
          return;
        }
        await signup(email, password);
        navigate(from, { replace: true });
      } else if (view === 'reset') {
        await resetPassword(email);
        setView('login');
      }
    } catch (error) {
      // Errors are handled in AuthContext
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setLoading(true);
    try {
      await loginWithGoogle();
      navigate(from, { replace: true });
    } catch (error) {
      // Error handled in AuthContext
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen premium-dark flex items-center justify-center p-4 selection:bg-amber-200 selection:text-amber-900 font-sans">
      <div className="w-full max-w-[440px]">
        {/* Logo Section */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-32 h-32 rounded-full bg-black shadow-[0_20px_50px_-20px_rgba(212,175,90,.65)] border-2 border-amber-400/60 mb-6 overflow-hidden ring-8 ring-amber-400/10">
            <img src="/logo.svg" alt="Dawat Al-Haram – Flavour House Logo" className="w-full h-full object-cover" />
          </div>
          <h1 className="text-2xl font-semibold text-[#fffbeb] tracking-tight mb-2 font-display">
            {view === 'login' && 'Sign in to Dawat Al-Haram – Flavour House'}
            {view === 'signup' && 'Create your account'}
            {view === 'reset' && 'Reset your password'}
          </h1>
          <p className="text-[#fde68a]/70 text-sm">
            {view === 'login' && 'Welcome back! Please enter your details.'}
            {view === 'signup' && 'Start managing your restaurant today.'}
            {view === 'reset' && 'We\'ll email you instructions to reset your password.'}
          </p>
        </div>

        {/* Main Card */}
        <div className="rounded-[28px] bg-[#211a12]/90 backdrop-blur shadow-[0_30px_70px_-25px_rgba(0,0,0,.85)] border border-amber-500/30 p-8">
          <form onSubmit={handleSubmit} className="space-y-5">
            <fieldset disabled={isBusy} className="space-y-5 disabled:opacity-80 transition-opacity">
              {/* Email Input */}
              <div className="space-y-1.5">
                <label className="block text-xs font-black uppercase tracking-[0.16em] text-[#fde68a]/80">Email</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-white/[0.06] border border-[#fde68a]/25 rounded-xl text-[#fffbeb] text-sm placeholder-[#fef3c7]/35 focus:outline-none transition-shadow"
                  placeholder="Enter your email"
                  required
                />
              </div>

              {/* Password Input */}
              {view !== 'reset' && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-black uppercase tracking-[0.16em] text-[#fde68a]/80">Password</label>
                    {view === 'login' && (
                      <button
                        type="button"
                        onClick={() => setView('reset')}
                        className="text-sm font-bold text-amber-300 hover:text-[#fde68a] transition-colors focus:outline-none"
                      >
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full px-3.5 py-2.5 bg-white/[0.06] border border-[#fde68a]/25 rounded-xl text-[#fffbeb] text-sm placeholder-[#fef3c7]/35 focus:outline-none transition-shadow"
                      placeholder="â€¢â€¢â€¢â€¢â€¢â€¢â€¢â€¢"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600 focus:outline-none"
                    >
                      {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>
              )}

              {/* Remember Me Toggle */}
              {view === 'login' && (
                <div className="flex items-center gap-2">
                  <input 
                    type="checkbox" 
                    id="remember"
                    className="w-4 h-4 rounded border-[#fde68a]/40 bg-white/10 accent-amber-500 cursor-pointer transition-all" 
                  />
                  <label htmlFor="remember" className="text-sm text-[#fef3c7]/70 cursor-pointer select-none">Remember for 30 days</label>
                </div>
              )}

              {/* Submit Button */}
              <button
                type="submit"
                disabled={isBusy}
                className="w-full py-3.5 px-4 btn-gold text-sm rounded-2xl focus:outline-none transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 uppercase tracking-widest"
              >
                {isBusy ? (
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                ) : (
                  view === 'login' ? 'Sign In' : view === 'signup' ? 'Create Account' : 'Reset Password'
                )}
              </button>
            </fieldset>
          </form>

          {/* View Toggle */}
          <div className="mt-6 text-center">
            {view === 'login' ? (
              <p className="text-sm text-[#fef3c7]/60">
                Don't have an account?{' '}
                <button
                  type="button"
                  onClick={() => setView('signup')}
                  disabled={isBusy}
                  className="font-bold text-amber-300 hover:text-[#fde68a] transition-colors focus:outline-none"
                >
                  Sign up
                </button>
              </p>
            ) : (
              <p className="text-sm text-[#fef3c7]/60">
                <button
                  type="button"
                  onClick={() => setView('login')}
                  disabled={isBusy}
                  className="font-bold text-[#fde68a] hover:text-[#fffbeb] focus:outline-none flex items-center justify-center gap-1 w-full"
                >
                  â† Back to login
                </button>
              </p>
            )}
          </div>

          {/* Social Auth hidden per request */}
        </div>

        {/* Feature Highlights (Signup Only) */}
        {view === 'signup' && (
          <div className="mt-8 grid grid-cols-2 gap-4 text-sm text-slate-600">
            <div className="flex items-center gap-2">
              <CheckCircle2 size={16} className="text-emerald-500" />
              <span>Real-time inventory</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 size={16} className="text-emerald-500" />
              <span>Detailed analytics</span>
            </div>
          </div>
        )}
      </div>

      {/* Loading Overlay */}
      {isBusy && (
        <div className="absolute inset-0 z-50 flex items-center justify-center pointer-events-auto bg-slate-50/50 backdrop-blur-[2px] transition-opacity duration-300">
          <div className="bg-white border border-slate-200 rounded-xl px-5 py-3 shadow-lg flex items-center gap-3">
            <div className="w-4 h-4 border-2 border-violet-200 border-t-violet-600 rounded-full animate-spin"></div>
            <p className="text-sm font-medium text-slate-700">Please wait...</p>
          </div>
        </div>
      )}
    </div>
  );
};

export default Login;
