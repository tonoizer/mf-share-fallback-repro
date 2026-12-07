import('./bootstrap').catch((error) => {
  document.body.dataset.bootstrapError = error.message;
  console.error('HOST_BOOTSTRAP_REJECTED', error.message);
});
