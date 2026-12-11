-- ============================================================
-- AUTOMATION CA2 - FULL SUPABASE DATABASE SETUP (1-CLICK RUN)
-- Copy toàn bộ file này vào Supabase SQL Editor và bấm RUN.
-- Tạo đầy đủ toàn bộ bảng, index, storage buckets & dữ liệu bảng giá mẫu.
-- ============================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================
-- 1. USERS & USER SETTINGS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.users (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT,
    full_name TEXT,
    role TEXT DEFAULT 'staff',
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);
ALTER TABLE public.users DISABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.user_settings (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT,
    theme TEXT DEFAULT 'dark',
    default_storage_path TEXT,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);
ALTER TABLE public.user_settings DISABLE ROW LEVEL SECURITY;

-- ============================================================
-- 2. SENDERS & TEMPLATES
-- ============================================================
CREATE TABLE IF NOT EXISTS public.senders (
    id TEXT PRIMARY KEY,
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    "senderName" TEXT,
    "senderEmail" TEXT,
    "smtpHost" TEXT,
    "smtpPort" INTEGER DEFAULT 465,
    "smtpUser" TEXT,
    "smtpPassword" TEXT,
    created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_senders_user_id ON public.senders(user_id);
ALTER TABLE public.senders DISABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.templates (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    content TEXT,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_templates_user_id ON public.templates(user_id);
ALTER TABLE public.templates DISABLE ROW LEVEL SECURITY;

-- ============================================================
-- 3. CAMPAIGNS & EMAIL LOGS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.campaigns (
    id TEXT PRIMARY KEY,
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    name TEXT,
    subject TEXT,
    sender_account_id TEXT,
    template TEXT,
    recipients JSONB DEFAULT '[]'::jsonb,
    attach_cert BOOLEAN DEFAULT false,
    status TEXT DEFAULT 'Chờ gửi',
    sent_count INTEGER DEFAULT 0,
    success_count INTEGER DEFAULT 0,
    error_count INTEGER DEFAULT 0,
    total_recipients INTEGER DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_campaigns_user_id ON public.campaigns(user_id, created_at DESC);
ALTER TABLE public.campaigns DISABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.email_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    campaign_id TEXT REFERENCES public.campaigns(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    customer_id TEXT,
    email TEXT,
    status TEXT DEFAULT 'pending',
    retry_count INTEGER DEFAULT 0,
    retry_reason TEXT,
    error_message TEXT,
    last_retry_time TIMESTAMPTZ,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_email_logs_campaign ON public.email_logs(campaign_id);
CREATE INDEX IF NOT EXISTS idx_email_logs_status ON public.email_logs(status);
ALTER TABLE public.email_logs DISABLE ROW LEVEL SECURITY;

-- ============================================================
-- 4. CUSTOMERS (CRM) & INTERACTIONS & CERTIFICATES
-- ============================================================
CREATE TABLE IF NOT EXISTS public.customers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    owner_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    mst TEXT,
    company_name TEXT,
    email TEXT,
    phone TEXT,
    service_type TEXT,
    customer_type TEXT,
    package_name TEXT,
    cks_type TEXT,
    start_date TEXT,
    duration TEXT,
    compensate_months INTEGER DEFAULT 0,
    expired_date TEXT,
    payment_status TEXT DEFAULT 'Chưa thanh toán',
    notes TEXT,
    pdf_url TEXT,
    serial TEXT,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);
-- Không thêm UNIQUE constraint (mst, user_id, service_type) để cho phép thêm nhiều dịch vụ trùng nhau cho cùng 1 khách hàng
ALTER TABLE public.customers DROP CONSTRAINT IF EXISTS customers_mst_user_service_key;
CREATE INDEX IF NOT EXISTS idx_customers_user_id ON public.customers(user_id);
CREATE INDEX IF NOT EXISTS idx_customers_mst ON public.customers(mst);
CREATE INDEX IF NOT EXISTS idx_customers_owner_user_id ON public.customers(user_id, owner_user_id);
ALTER TABLE public.customers DISABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.customer_interactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    type TEXT NOT NULL DEFAULT 'note',
    content TEXT NOT NULL,
    created_by TEXT,
    created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_customer_interactions_customer ON public.customer_interactions(customer_id, created_at DESC);
ALTER TABLE public.customer_interactions DISABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.certificates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    mst TEXT UNIQUE NOT NULL,
    company_name TEXT,
    serial TEXT,
    pdf_url TEXT,
    pdf_status TEXT DEFAULT 'pending',
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_certificates_mst ON public.certificates(mst);
ALTER TABLE public.certificates DISABLE ROW LEVEL SECURITY;

-- ============================================================
-- 5. NOTIFICATIONS & WEEKLY TASKS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT,
    ref_id TEXT,
    is_read BOOLEAN DEFAULT false,
    created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON public.notifications(user_id, is_read, created_at DESC);
ALTER TABLE public.notifications DISABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.weekly_tasks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    is_done BOOLEAN DEFAULT false,
    due_date DATE,
    task_type TEXT DEFAULT 'next_week',
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_weekly_tasks_user ON public.weekly_tasks(user_id, due_date);
ALTER TABLE public.weekly_tasks DISABLE ROW LEVEL SECURITY;

-- ============================================================
-- 6. QUOTATIONS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.quotations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    customer_name TEXT NOT NULL,
    mst TEXT,
    service TEXT,
    package_id TEXT,
    duration TEXT,
    quantity NUMERIC DEFAULT 0,
    price NUMERIC DEFAULT 0,
    total NUMERIC DEFAULT 0,
    file_url TEXT,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);
ALTER TABLE public.quotations DISABLE ROW LEVEL SECURITY;

-- ============================================================
-- 7. PRICING SYSTEM (NEW + LEGACY)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.pricing_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    is_active BOOLEAN DEFAULT false,
    created_at TIMESTAMPTZ DEFAULT now()
);
ALTER TABLE public.pricing_versions DISABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.service_categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL UNIQUE
);
ALTER TABLE public.service_categories DISABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.pricing_services (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    category_id UUID REFERENCES public.service_categories(id) ON DELETE CASCADE,
    UNIQUE(name, category_id)
);
ALTER TABLE public.pricing_services DISABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.pricing_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_id UUID REFERENCES public.pricing_versions(id) ON DELETE CASCADE,
    product_group TEXT,
    subject_type TEXT,
    transaction_type TEXT,
    product_code TEXT,
    package_name TEXT,
    service_fee DECIMAL(15, 0) DEFAULT 0,
    token_fee DECIMAL(15, 0) DEFAULT 0,
    vat_fee DECIMAL(15, 0) DEFAULT 0,
    total_price DECIMAL(15, 0) NOT NULL,
    notes TEXT,
    is_active BOOLEAN DEFAULT true,
    effective_date DATE DEFAULT CURRENT_DATE,
    created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pricing_items_version ON public.pricing_items(version_id);
CREATE INDEX IF NOT EXISTS idx_pricing_versions_active ON public.pricing_versions(is_active) WHERE is_active = true;
ALTER TABLE public.pricing_items DISABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.service_pricing (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    service_name TEXT NOT NULL,
    package_name TEXT NOT NULL,
    duration_months INTEGER NOT NULL,
    price DECIMAL(15, 0) NOT NULL,
    description TEXT,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now(),
    user_id UUID REFERENCES auth.users(id)
);
ALTER TABLE public.service_pricing DISABLE ROW LEVEL SECURITY;

-- Seed Pricing Data
INSERT INTO public.service_categories (name) VALUES ('Công ty'), ('Cá nhân/HKD') ON CONFLICT DO NOTHING;

DO $$
DECLARE
    v_company_id UUID;
    v_individual_id UUID;
    v_version_id UUID;
BEGIN
    SELECT id INTO v_company_id FROM public.service_categories WHERE name = 'Công ty';
    SELECT id INTO v_individual_id FROM public.service_categories WHERE name = 'Cá nhân/HKD';

    INSERT INTO public.pricing_services (name, category_id) VALUES
    ('Chữ ký số (CA2)', v_company_id),
    ('Hóa đơn điện tử', v_company_id),
    ('Remote Signing', v_company_id),
    ('Bảo hiểm EBH', v_company_id)
    ON CONFLICT DO NOTHING;

    INSERT INTO public.pricing_services (name, category_id) VALUES
    ('Chữ ký số (CA2)', v_individual_id),
    ('Remote Signing', v_individual_id)
    ON CONFLICT DO NOTHING;

    SELECT id INTO v_version_id FROM public.pricing_versions WHERE name = 'Bảng giá CA2 - Nguồn file MD' LIMIT 1;
    IF v_version_id IS NULL THEN
        UPDATE public.pricing_versions SET is_active = false;
        INSERT INTO public.pricing_versions (name, is_active) VALUES ('Bảng giá CA2 - Nguồn file MD', true) RETURNING id INTO v_version_id;
    ELSE
        UPDATE public.pricing_versions SET is_active = false;
        UPDATE public.pricing_versions SET is_active = true WHERE id = v_version_id;
        DELETE FROM public.pricing_items WHERE version_id = v_version_id;
    END IF;

    INSERT INTO public.pricing_items (version_id, product_group, subject_type, transaction_type, product_code, package_name, service_fee, token_fee, vat_fee, total_price, notes, is_active) VALUES
    (v_version_id, 'CKS', 'Công ty', 'Cấp mới', 'CKS-DN-NEW-12', '12 tháng', 1161000, 500000, 132880, 1793880, '', true),
    (v_version_id, 'CKS', 'Công ty', 'Cấp mới', 'CKS-DN-NEW-24', '24 tháng', 1992000, 500000, 199360, 2691360, '', true),
    (v_version_id, 'CKS', 'Công ty', 'Cấp mới', 'CKS-DN-NEW-36', '36 tháng', 2828000, 0, 226240, 3054240, 'Miễn phí Token', true),
    (v_version_id, 'CKS', 'Công ty', 'Gia hạn', 'CKS-DN-RNW-12', '12 tháng', 1161000, 0, 92880, 1253880, '', true),
    (v_version_id, 'CKS', 'Công ty', 'Gia hạn', 'CKS-DN-RNW-24', '24 tháng', 1992000, 0, 159360, 2151360, '', true),
    (v_version_id, 'CKS', 'Công ty', 'Gia hạn', 'CKS-DN-RNW-36', '36 tháng', 2643000, 0, 211440, 2854440, '', true),
    (v_version_id, 'CKS', 'Cá nhân, Hộ KD, CN thuộc TC', 'Cấp mới', 'CKS-CN-NEW-12', '12 tháng', 490000, 500000, 79200, 1069200, '', true),
    (v_version_id, 'CKS', 'Cá nhân, Hộ KD, CN thuộc TC', 'Cấp mới', 'CKS-CN-NEW-24', '24 tháng', 890000, 500000, 111200, 1501200, '', true),
    (v_version_id, 'CKS', 'Cá nhân, Hộ KD, CN thuộc TC', 'Cấp mới', 'CKS-CN-NEW-36', '36 tháng', 1800000, 0, 144000, 1944000, 'Miễn phí Token', true),
    (v_version_id, 'CKS', 'Cá nhân, Hộ KD, CN thuộc TC', 'Gia hạn', 'CKS-CN-RNW-12', '12 tháng', 490000, 0, 39200, 529200, '', true),
    (v_version_id, 'CKS', 'Cá nhân, Hộ KD, CN thuộc TC', 'Gia hạn', 'CKS-CN-RNW-24', '24 tháng', 890000, 0, 71200, 961200, '', true),
    (v_version_id, 'CKS', 'Cá nhân, Hộ KD, CN thuộc TC', 'Gia hạn', 'CKS-CN-RNW-36', '36 tháng', 1300000, 0, 104000, 1404000, '', true),
    (v_version_id, 'RS', 'Cá nhân', 'Cấp mới', 'RS-CN-1M', '1 tháng', 31800, 0, 2544, 34344, '', true),
    (v_version_id, 'RS', 'Cá nhân', 'Cấp mới', 'RS-CN-3M', '3 tháng', 59000, 0, 4720, 63720, '', true),
    (v_version_id, 'RS', 'Cá nhân', 'Cấp mới', 'RS-CN-6M', '6 tháng', 100000, 0, 8000, 108000, '', true),
    (v_version_id, 'RS', 'Cá nhân', 'Theo năm', 'RS-CN-1Y', '1 năm', 181800, 0, 14544, 196344, '', true),
    (v_version_id, 'RS', 'Cá nhân', 'Theo năm', 'RS-CN-2Y', '2 năm', 345500, 0, 27640, 373140, '', true),
    (v_version_id, 'RS', 'Cá nhân', 'Theo năm', 'RS-CN-3Y', '3 năm', 491000, 0, 39280, 530280, '', true),
    (v_version_id, 'RS', 'CN thuộc TC', 'Theo năm', 'RS-CNTC-1Y', '1 năm', 318000, 0, 25440, 343440, '', true),
    (v_version_id, 'RS', 'CN thuộc TC', 'Theo năm', 'RS-CNTC-2Y', '2 năm', 564000, 0, 45120, 609120, '', true),
    (v_version_id, 'RS', 'CN thuộc TC', 'Theo năm', 'RS-CNTC-3Y', '3 năm', 764000, 0, 61120, 825120, '', true),
    (v_version_id, 'RS', 'Hộ KD', 'Theo năm', 'RS-HKD-1Y', '1 năm', 318000, 0, 25440, 343440, '', true),
    (v_version_id, 'RS', 'Hộ KD', 'Theo năm', 'RS-HKD-2Y', '2 năm', 564000, 0, 45120, 609120, '', true),
    (v_version_id, 'RS', 'Hộ KD', 'Theo năm', 'RS-HKD-3Y', '3 năm', 764000, 0, 61120, 825120, '', true),
    (v_version_id, 'RS', 'Công ty', 'Theo năm', 'RS-DN-1Y', '1 năm', 1136000, 0, 90880, 1226880, '', true),
    (v_version_id, 'RS', 'Công ty', 'Theo năm', 'RS-DN-2Y', '2 năm', 2000000, 0, 160000, 2160000, '', true),
    (v_version_id, 'RS', 'Công ty', 'Theo năm', 'RS-DN-3Y', '3 năm', 2637000, 0, 210960, 2847960, '', true),
    (v_version_id, 'RS', 'Cá nhân', 'Theo lượt', 'RS-CN-10L', '10 lần/tháng', 18000, 0, 1440, 19440, '~1.944đ/lần', true),
    (v_version_id, 'SP', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'SP-LITE', 'SP-Lite', 0, 0, 0, 0, 'Miễn phí vĩnh viễn', true),
    (v_version_id, 'SP', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'SP-100', 'SP-100', 0, 0, 0, 250000, '', true),
    (v_version_id, 'SP', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'SP-300', 'SP-300', 0, 0, 0, 690000, '', true),
    (v_version_id, 'SP', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'SP-500', 'SP-500', 0, 0, 0, 1110000, '', true),
    (v_version_id, 'SP', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'SP-1000', 'SP-1000', 0, 0, 0, 2100000, '', true),
    (v_version_id, 'SP', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'SP-2000', 'SP-2000', 0, 0, 0, 4000000, '', true),
    (v_version_id, 'SP', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'SP-5000', 'SP-5000', 0, 0, 0, 9500000, '', true),
    (v_version_id, 'SP', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'SP-MAX', 'SP-MAX', 0, 0, 0, 0, '', true),
    (v_version_id, 'eINVOICE', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo lượt', 'EI-300', 'CA2-eI300', 500000, 0, 0, 800000, '', true),
    (v_version_id, 'eINVOICE', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo lượt', 'EI-500', 'CA2-eI500', 500000, 0, 0, 925000, '', true),
    (v_version_id, 'eINVOICE', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo lượt', 'EI-1000', 'CA2-eI1.000', 500000, 0, 0, 1175000, '', true),
    (v_version_id, 'eINVOICE', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo lượt', 'EI-2000', 'CA2-eI2.000', 500000, 0, 0, 1600000, '', true),
    (v_version_id, 'eINVOICE', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo lượt', 'EI-5000', 'CA2-eI5.000', 500000, 0, 0, 2750000, '', true),
    (v_version_id, 'eINVOICE', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo lượt', 'EI-10000', 'CA2-eI10.000', 500000, 0, 0, 4000000, '', true),
    (v_version_id, 'eINVOICE', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo lượt', 'EI-EXTRA', 'CA2-eIExtra', 500000, 0, 0, 0, '', true),
    (v_version_id, 'eINVOICE', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'IR-100', 'IR-100', 0, 0, 0, 100000, '', true),
    (v_version_id, 'eINVOICE', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'IR-300', 'IR-300', 0, 0, 0, 200000, '', true),
    (v_version_id, 'eINVOICE', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'IR-500', 'IR-500', 0, 0, 0, 290000, '', true),
    (v_version_id, 'eINVOICE', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'IR-700', 'IR-700', 0, 0, 0, 380000, '', true),
    (v_version_id, 'eINVOICE', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'IR-1000', 'IR-1000', 0, 0, 0, 500000, '', true),
    (v_version_id, 'eINVOICE', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'IR-3000', 'IR-3000', 0, 0, 0, 990000, '', true),
    (v_version_id, 'eINVOICE', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'IR-5000', 'IR-5000', 0, 0, 0, 1200000, '', true),
    (v_version_id, 'eINVOICE', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'IR-10000', 'IR-10.000', 0, 0, 0, 1999000, '', true),
    (v_version_id, 'IVM', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'IVM-100', 'IVM-100', 0, 0, 0, 100000, '', true),
    (v_version_id, 'IVM', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'IVM-300', 'IVM-300', 0, 0, 0, 200000, '', true),
    (v_version_id, 'IVM', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'IVM-500', 'IVM-500', 0, 0, 0, 290000, '', true),
    (v_version_id, 'IVM', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'IVM-700', 'IVM-700', 0, 0, 0, 380000, '', true),
    (v_version_id, 'IVM', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'IVM-1000', 'IVM-1000', 0, 0, 0, 500000, '', true),
    (v_version_id, 'IVM', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'IVM-3000', 'IVM-3000', 0, 0, 0, 990000, '', true),
    (v_version_id, 'IVM', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'IVM-5000', 'IVM-5000', 0, 0, 0, 1200000, '', true),
    (v_version_id, 'IVM', 'Cá nhân, Hộ KD, Công ty, CN thuộc TC', 'Theo năm', 'IVM-10000', 'IVM-10.000', 0, 0, 0, 1999000, '', true);
END $$;

-- ============================================================
-- 8. SEO MODULE TABLES
-- ============================================================
CREATE TABLE IF NOT EXISTS public.tax_news (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title TEXT NOT NULL,
    summary TEXT,
    content TEXT,
    source TEXT,
    url TEXT UNIQUE NOT NULL,
    publish_date TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tax_news_url ON public.tax_news(url);
ALTER TABLE public.tax_news DISABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.seo_posts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    keyword TEXT,
    image_url TEXT,
    status TEXT DEFAULT 'draft',
    created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_seo_posts_user_id ON public.seo_posts(user_id);
ALTER TABLE public.seo_posts DISABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.seo_images (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    prompt TEXT NOT NULL,
    image_url TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_seo_images_user_id ON public.seo_images(user_id);
ALTER TABLE public.seo_images DISABLE ROW LEVEL SECURITY;

-- ============================================================
-- 9. STORAGE BUCKETS & POLICIES
-- ============================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES
    ('certificates', 'certificates', true, 10485760),
    ('marketing-docs', 'marketing-docs', true, 10485760),
    ('pdf-attachments', 'pdf-attachments', true, 10485760),
    ('pdfs', 'pdfs', true, 10485760),
    ('quotation-templates', 'quotation-templates', true, 10485760)
ON CONFLICT (id) DO UPDATE SET public = true;

DROP POLICY IF EXISTS "Public Read All App Buckets" ON storage.objects;
CREATE POLICY "Public Read All App Buckets" ON storage.objects
    FOR SELECT USING (bucket_id IN ('certificates', 'marketing-docs', 'pdf-attachments', 'pdfs', 'quotation-templates'));

DROP POLICY IF EXISTS "Allow All Ops App Buckets" ON storage.objects;
CREATE POLICY "Allow All Ops App Buckets" ON storage.objects
    FOR ALL USING (bucket_id IN ('certificates', 'marketing-docs', 'pdf-attachments', 'pdfs', 'quotation-templates'))
    WITH CHECK (bucket_id IN ('certificates', 'marketing-docs', 'pdf-attachments', 'pdfs', 'quotation-templates'));

-- ============================================================
-- 10. VERIFY
-- ============================================================
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
ORDER BY table_name;
