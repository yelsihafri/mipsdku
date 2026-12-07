CREATE TABLE IF NOT EXISTS products (
    id          INT AUTO_INCREMENT PRIMARY KEY,
    name        VARCHAR(255)  NOT NULL,
    price       DECIMAL(10,2) NOT NULL,
    description TEXT,
    stock       INT           NOT NULL DEFAULT 0,
    image       MEDIUMTEXT    NOT NULL,
    created_at  TIMESTAMP     DEFAULT CURRENT_TIMESTAMP
);

-- Data Contoh
INSERT INTO products (name, description, price, stock, image) VALUES
(
    'Keyboard Mekanikal',
    'Keyboard mekanikal switch blue',
    500000,
    25,
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Yp0AAAAASUVORK5CYII='
),
(
    'Mouse Wireless',
    'Mouse wireless dengan sensor optical',
    350000,
    10,
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Yp0AAAAASUVORK5CYII='
),
(
    'Headset Gaming',
    'Headset gaming dengan kualitas audio terbaik',
    800000,
    15,
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Yp0AAAAASUVORK5CYII='
),
(
    'Speaker Bluetooth',
    'Speaker bluetooth portabel dengan suara jernih dan baterai tahan lama',
    450000,
    18,
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Yp0AAAAASUVORK5CYII='
),
(
    'Webcam HD',
    'Webcam Full HD untuk meeting dan streaming dengan gambar tajam',
    650000,
    12,
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Yp0AAAAASUVORK5CYII='
),
(
    'Stand Laptop Aluminium',
    'Stand laptop aluminium yang kokoh dan nyaman untuk meja kerja',
    275000,
    30,
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Yp0AAAAASUVORK5CYII='
);
