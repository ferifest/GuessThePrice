import os
bind=os.getenv('GTP_BIND', f"0.0.0.0:{os.getenv('PORT', '10000')}")
workers=1
worker_class='gthread'
threads=8
accesslog=None

def post_worker_init(worker):
    from twitch import boot
    boot()
